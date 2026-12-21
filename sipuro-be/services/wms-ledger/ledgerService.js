'use strict';

/**
 * Ledger WMS06: perencanaan (preview) dan penulisan (commit) dalam satu modul yang dipanggil
 * oleh unggah lot produksi dan unggah DO.
 *
 *  - Saklar LEDGER_ENABLED (environment): bawaan MATI. Selama mati, tidak ada query ke tabel ledger,
 *    sehingga deploy tidak mengubah perilaku apa pun dan aman dilakukan sebelum tabel dibuat.
 *  - buildLedgerPlan: membaca baris, menyaring item terdaftar, membandingkan dengan ledger (hitungan kemunculan).
 *    Tidak menulis apa pun; aman dipanggil dari preview.
 *  - applyLedgerPlan: dipanggil di dalam transaksi commit (setelah rencana dihitung ulang dengan data terbaru).
 */

const { parseLedgerRows } = require('./ledgerParser');
const { planLedgerChanges, computeLedgerFingerprint } = require('./ledgerDiff');
const { loadProductIdByCode, loadStoredByHash, insertUploadLog, insertNewRows, applyChanges } = require('./ledgerStore');
const { MODE, SOURCE } = require('./ledgerRules');

const isLedgerEnabled = (env = process.env) => String((env && env.LEDGER_ENABLED) || '').trim().toLowerCase() === 'true';

const MAX_UNREGISTERED_ITEMS_SHOWN = 20;

/** Ringkasan per trans type untuk pemberitahuan di pratinjau: jumlah baris dan total qty masuk/keluar. */
const summarizeTransTypes = (rows) => {
    const map = new Map();
    for (const row of rows) {
        if (!map.has(row.transType)) map.set(row.transType, { transType: row.transType, rowCount: 0, qtyIn: 0, qtyOut: 0 });
        const entry = map.get(row.transType);
        entry.rowCount += 1;
        entry.qtyIn += row.qtyIn;
        entry.qtyOut += row.qtyOut;
    }
    return [...map.values()].sort((a, b) => a.transType.localeCompare(b.transType));
};

/**
 * @param {object} queryable koneksi atau pool (hanya dipakai membaca)
 * @param {{ sheetRows: Array<{cells: any[], excelRowNumber: number}>, columns: object }} input
 */
const buildLedgerPlan = async (queryable, { sheetRows, columns }) => {
    const { rows } = parseLedgerRows(sheetRows, columns);

    const productIdByCode = await loadProductIdByCode(queryable);
    const registered = [];
    const unregisteredItems = new Map();
    for (const row of rows) {
        const idProduct = productIdByCode.get(row.itemCode);
        if (idProduct === undefined) {
            unregisteredItems.set(row.itemCode, (unregisteredItems.get(row.itemCode) || 0) + 1);
        } else {
            registered.push({ ...row, idProduct });
        }
    }

    const storedByHash = await loadStoredByHash(queryable, registered.map((r) => r.identityHash));
    const { newRows, changes, sameCount, ledgerSurplus } = planLedgerChanges(registered, storedByHash);

    const plan = {
        rowsInFile: rows.length,
        rowsRegistered: registered.length,
        rowsUnregistered: rows.length - registered.length,
        unregisteredItems: [...unregisteredItems.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, MAX_UNREGISTERED_ITEMS_SHOWN)
            .map(([itemCode, rowCount]) => ({ itemCode, rowCount })),
        newRows,
        changes,
        sameCount,
        ledgerSurplus,
        newRowsByTransType: summarizeTransTypes(newRows)
    };
    plan.fingerprint = computeLedgerFingerprint(plan);
    return plan;
};

/**
 * Menulis rencana ke database. Harus di dalam transaksi ber-lock; rencana harus dihitung di dalam transaksi yang sama.
 * Mengembalikan jumlah yang ditulis, atau null bila tidak ada yang perlu ditulis.
 */
const applyLedgerPlan = async (connection, plan, { fileName, processTimestamp, fileHash, mode = MODE.NORMAL, source = SOURCE.LOT, userId }) => {
    const counts = {
        rowsInFile: plan.rowsInFile,
        rowsUnregistered: plan.rowsUnregistered,
        rowsInserted: plan.newRows.length,
        rowsSame: plan.sameCount,
        rowsChanged: new Set(plan.changes.map((c) => c.ledgerId)).size
    };

    const uploadId = await insertUploadLog(connection, { fileName, processTimestamp, fileHash, mode, source, counts, userId });
    await insertNewRows(connection, uploadId, plan.newRows);
    await applyChanges(connection, uploadId, plan.changes);

    return { uploadId, ...counts };
};

module.exports = { isLedgerEnabled, summarizeTransTypes, buildLedgerPlan, applyLedgerPlan };
