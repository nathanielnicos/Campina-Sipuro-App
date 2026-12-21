'use strict';

/**
 * Jembatan antara unggah lot produksi / unggah DO dan ledger WMS06.
 * Semua fungsi di sini hanya dipanggil controller bila LEDGER_ENABLED=true (lihat ledgerService.isLedgerEnabled);
 * selama saklar mati tidak ada kode di sini yang berjalan.
 *
 *  - loadLedgerPlanForFile : membaca SEMUA baris file memakai format scope LOT (26 kolom), lalu menyusun rencana ledger.
 *  - joinFingerprint / splitFingerprint : satu sidik untuk alokasi dan ledger, agar klien (FE) tidak perlu kolom baru.
 *    Bentuknya "<sidik alokasi>~<sidik ledger>"; sidik alokasi berupa heksadesimal sehingga "~" tidak pernah muncul di dalamnya.
 *  - describeLedgerPlan : ringkasan untuk pratinjau (tanpa baris mentah).
 *  - selectChangesToApply : perubahan Exp Date hanya ditimpa bila pengguna memilih "apply"; perubahan Status selalu ditimpa.
 *  - commitLedger : menulis rencana di dalam transaksi commit yang sama dengan alokasi.
 */

const { readUploadSheet } = require('../../utils/excelUploadReader');
const { loadUploadFormat } = require('../upload-format/uploadFormatLoader');
const { SCOPE, normalizeTransType } = require('../upload-trans-type/uploadTransTypeRules');
const { buildLedgerPlan, applyLedgerPlan } = require('./ledgerService');
const { FIELD_CHANGE, MODE } = require('./ledgerRules');

const FINGERPRINT_SEPARATOR = '~';
const MAX_CHANGE_SAMPLES = 20;
const EXP_DATE_APPLY = 'apply';

/** Rencana ledger untuk sebuah file. Format selalu scope LOT karena kolom ledger dipetakan di sana. */
const loadLedgerPlanForFile = async (queryable, fileBuffer) => {
    const format = await loadUploadFormat(queryable, SCOPE.LOT);
    const { rows } = readUploadSheet(fileBuffer, format);
    return buildLedgerPlan(queryable, { sheetRows: rows, columns: format.columns });
};

const joinFingerprint = (allocationFingerprint, ledgerPlan) => (
    ledgerPlan ? `${allocationFingerprint}${FINGERPRINT_SEPARATOR}${ledgerPlan.fingerprint}` : allocationFingerprint
);

/**
 * Memisahkan sidik dari klien. Saklar mati: seluruhnya sidik alokasi (perilaku lama).
 * Saklar menyala tetapi sidik tidak memuat bagian ledger (pratinjau dibuat saat saklar mati): bagian ledger kosong
 * sehingga tidak akan pernah cocok dan commit ditolak 409 (pengguna diminta mengunggah ulang).
 */
const splitFingerprint = (clientFingerprint, ledgerEnabled) => {
    if (!ledgerEnabled) return { allocation: clientFingerprint, ledger: null };
    const index = clientFingerprint.indexOf(FINGERPRINT_SEPARATOR);
    if (index < 0) return { allocation: clientFingerprint, ledger: '' };
    return {
        allocation: clientFingerprint.slice(0, index),
        ledger: clientFingerprint.slice(index + FINGERPRINT_SEPARATOR.length)
    };
};

const expDateChoiceOf = (raw) => (String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase() === EXP_DATE_APPLY ? EXP_DATE_APPLY : 'skip');

/** Perubahan Status selalu ditimpa; perubahan Exp Date hanya bila dipilih "apply" (bawaan: tidak ditimpa). */
const selectChangesToApply = (plan, expDateChoice) => {
    if (expDateChoiceOf(expDateChoice) === EXP_DATE_APPLY) return plan;
    return { ...plan, changes: plan.changes.filter((c) => c.field !== FIELD_CHANGE.EXP_DATE) };
};

const hasLedgerWork = (plan) => Boolean(plan) && (plan.newRows.length > 0 || plan.changes.length > 0);

const loadRegisteredTransTypes = async (queryable) => {
    const [rows] = await queryable.query('SELECT trans_type FROM upload_trans_types WHERE is_active = 1');
    return new Set(rows.map((r) => normalizeTransType(r.trans_type)));
};

/**
 * Jenis transaksi dengan baris baru yang belum terdaftar di Setting > Trans Type dan bergerak satu arah
 * (hanya masuk atau hanya keluar): bisa menambah/mengurangi stok sebuah pasangan lot-item. Jenis dua arah
 * (pindah gudang: keluar dan masuk sekaligus) tidak mengubah total sehingga tidak diberitahukan.
 * Hanya pemberitahuan; tidak menghalangi commit.
 */
const findUnregisteredOneDirectionTypes = (byTransType, registered) => byTransType
    .filter((t) => !registered.has(normalizeTransType(t.transType)) && (t.qtyIn > 0) !== (t.qtyOut > 0))
    .map((t) => ({ transType: t.transType, rowCount: t.rowCount, qtyIn: t.qtyIn, qtyOut: t.qtyOut }));

/** Ringkasan rencana untuk pratinjau. Hanya membaca database. */
const describeLedgerPlan = async (queryable, plan) => {
    const statusChanges = plan.changes.filter((c) => c.field === FIELD_CHANGE.STATUS);
    const expDateChanges = plan.changes.filter((c) => c.field === FIELD_CHANGE.EXP_DATE);

    const registered = await loadRegisteredTransTypes(queryable);

    // Contoh baris yang berbeda (item, lot, nilai lama -> baru) agar pengguna bisa memutuskan
    const sampleChanges = plan.changes.slice(0, MAX_CHANGE_SAMPLES);
    const sampleIds = [...new Set(sampleChanges.map((c) => c.ledgerId))];
    const infoById = new Map();
    if (sampleIds.length > 0) {
        const [rows] = await queryable.query('SELECT id, item_code, lot_num, trans_type FROM wms_ledger WHERE id IN (?)', [sampleIds]);
        rows.forEach((r) => infoById.set(r.id, r));
    }

    return {
        enabled: true,
        rowsInFile: plan.rowsInFile,
        rowsRegistered: plan.rowsRegistered,
        rowsUnregistered: plan.rowsUnregistered,
        unregisteredItems: plan.unregisteredItems,
        newCount: plan.newRows.length,
        sameCount: plan.sameCount,
        changedCount: new Set(plan.changes.map((c) => c.ledgerId)).size,
        statusChangeCount: statusChanges.length,
        expDateChangeCount: expDateChanges.length,
        ledgerSurplus: plan.ledgerSurplus,
        newRowsByTransType: plan.newRowsByTransType,
        unregisteredTransTypes: findUnregisteredOneDirectionTypes(plan.newRowsByTransType, registered),
        sampleChanges: sampleChanges.map((c) => {
            const info = infoById.get(c.ledgerId) || {};
            return {
                field: c.field,
                itemCode: info.item_code || '',
                lotNum: info.lot_num || '',
                transType: info.trans_type || '',
                oldValue: c.oldValue,
                newValue: c.newValue
            };
        })
    };
};

/**
 * Menulis rencana di dalam transaksi commit. `plan` harus dihitung ulang di dalam transaksi yang sama
 * dan sidiknya sudah dicocokkan dengan pratinjau.
 */
const commitLedger = async (connection, plan, { source, fileName, processTimestamp, fileHash, userId, expDateChoice }) => {
    const toApply = selectChangesToApply(plan, expDateChoice);
    const result = await applyLedgerPlan(connection, toApply, { fileName, processTimestamp, fileHash, mode: MODE.NORMAL, source, userId });
    return {
        ...result,
        expDateChangesSkipped: plan.changes.length - toApply.changes.length
    };
};

module.exports = {
    FINGERPRINT_SEPARATOR,
    loadLedgerPlanForFile,
    joinFingerprint,
    splitFingerprint,
    expDateChoiceOf,
    selectChangesToApply,
    hasLedgerWork,
    findUnregisteredOneDirectionTypes,
    describeLedgerPlan,
    commitLedger
};
