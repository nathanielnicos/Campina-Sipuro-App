'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    SCOPE, fieldsOf, defaultSettings, validateSettings, settingsToEntries, settingsFromRows, buildFormat
} = require('../../services/upload-format/uploadFormatRules');
const { listFormats } = require('../../services/upload-format/uploadFormatService');
const { FIELDS, defaultColumnLetters } = require('../../services/wms-ledger/ledgerRules');
const { parseLedgerRows } = require('../../services/wms-ledger/ledgerParser');
const { makeCells } = require('./ledgerTestHelpers');

test('scope LOT memuat tepat semua kolom ledger (kunci, label, kolom bawaan sama dengan ledgerRules)', () => {
    const lot = fieldsOf(SCOPE.LOT);
    assert.deepEqual(lot.map((f) => f.key).sort(), FIELDS.map((f) => f.key).sort());
    for (const ledgerField of FIELDS) {
        const mapped = lot.find((f) => f.key === ledgerField.key);
        assert.equal(mapped.column, ledgerField.defaultColumn, ledgerField.key);
        assert.equal(mapped.label, ledgerField.label, ledgerField.key);
    }
    assert.deepEqual(defaultSettings(SCOPE.LOT).columns, defaultColumnLetters());
});

test('9 field produksi lot tetap di urutan semula; 17 kolom khusus ledger menyusul dan diberi penanda', () => {
    const lot = fieldsOf(SCOPE.LOT);
    assert.deepEqual(lot.slice(0, 9).map((f) => f.key), ['TRANS_TYPE', 'STATUS', 'TRANS_DATE', 'ITEM', 'DOC_SOURCE', 'LOT_NUMBER', 'EXP_DATE', 'QTY_IN', 'QTY_OUT']);
    assert.equal(lot.length, 26);
    assert.ok(lot.slice(0, 9).every((f) => !f.ledgerOnly));
    assert.ok(lot.slice(9).every((f) => f.ledgerOnly === true));
    assert.equal(fieldsOf(SCOPE.DO).some((f) => f.ledgerOnly), false);
});

test('pengaturan bawaan LOT sah (tidak ada kolom kembar); kolom ledger tidak boleh sama dengan kolom lain', () => {
    const base = defaultSettings(SCOPE.LOT);
    assert.deepEqual(validateSettings(SCOPE.LOT, base), []);
    assert.equal(new Set(Object.values(base.columns)).size, 26);
    const clash = validateSettings(SCOPE.LOT, { ...base, columns: { ...base.columns, CURRENT_SUB: 'J' } });
    assert.ok(clash.some((e) => /cannot use the same column \(J\)/.test(e)));
    const clash2 = validateSettings(SCOPE.LOT, { ...base, columns: { ...base.columns, TRANS_TYPE: 'X' } });
    assert.ok(clash2.some((e) => /cannot use the same column \(X\)/.test(e)));
    const empty = validateSettings(SCOPE.LOT, { ...base, columns: { ...base.columns, FROM_SUB: '' } });
    assert.ok(empty.some((e) => /From Sub: column must be/.test(e)));
});

test('penyimpanan bolak-balik untuk kolom ledger; nilai yang belum tersimpan memakai bawaan', () => {
    const settings = { ...defaultSettings(SCOPE.LOT), columns: { ...defaultSettings(SCOPE.LOT).columns, FROM_SUB: 'AZ', CREATED_BY: 'BA' } };
    const entries = settingsToEntries(SCOPE.LOT, settings);
    assert.equal(entries.length, 2 + 26);
    const rows = entries.map((e) => ({ setting_key: e.key, setting_value: e.value }));
    assert.deepEqual(settingsFromRows(SCOPE.LOT, rows), settings);
    // tabel lama (hanya 9 kunci produksi) tetap terbaca; kolom ledger memakai bawaan
    const legacy = rows.filter((r) => ['START_ROW', 'TIMESTAMP_CELL', 'COL_TRANS_TYPE', 'COL_STATUS', 'COL_TRANS_DATE', 'COL_ITEM', 'COL_DOC_SOURCE', 'COL_LOT_NUMBER', 'COL_EXP_DATE', 'COL_QTY_IN', 'COL_QTY_OUT'].includes(r.setting_key));
    assert.deepEqual(settingsFromRows(SCOPE.LOT, legacy).columns, defaultSettings(SCOPE.LOT).columns);
});

test('daftar format: hanya kolom ledger yang membawa penanda ledgerOnly', async () => {
    const db = { query: async () => [[]] };
    const [lot, doView] = await listFormats(db);
    assert.equal(lot.columns.length, 26);
    assert.equal(lot.columns.find((c) => c.key === 'FROM_SUB').ledgerOnly, true);
    assert.deepEqual(lot.columns.find((c) => c.key === 'DOC_SOURCE'), { key: 'DOC_SOURCE', label: 'Doc Source', column: 'E', defaultColumn: 'E' });
    assert.equal(doView.columns.some((c) => c.ledgerOnly), false);
});

test('format bawaan LOT membaca baris ledger lengkap (From/To Sub, Current Sub, qty default) lewat parser ledger', () => {
    const format = buildFormat(SCOPE.LOT, defaultSettings(SCOPE.LOT));
    const cells = makeCells({ TRANS_TYPE: 'Move Order Transfer', FROM_SUB: 'RKT-PRO-01', TO_SUB: 'RKT-STG-01', CURRENT_SUB: 'RKT-STG-01', QTY_IN: 5, QTY_IN_DEFAULT: '5.5', QTY_OUT: '' }, format.columns);
    const { rows } = parseLedgerRows([{ cells, excelRowNumber: 7 }], format.columns);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].fromSub, 'RKT-PRO-01');
    assert.equal(rows[0].toSub, 'RKT-STG-01');
    assert.equal(rows[0].currentSub, 'RKT-STG-01');
    assert.equal(rows[0].qtyIn, 5);
    assert.equal(rows[0].qtyInDefault, '5.5');
    assert.equal(rows[0].createdBy, '53667 - Dinda Lestari');
});

test('kolom ledger yang diarahkan ke kolom kosong terbaca kosong (bukan gagal)', () => {
    const settings = defaultSettings(SCOPE.LOT);
    settings.columns.MACHINE_NO = 'AZ';
    settings.columns.QTY_IN_DEFAULT = 'BA';
    const format = buildFormat(SCOPE.LOT, settings);
    const cells = makeCells({ MACHINE_NO: 'M-1', QTY_IN_DEFAULT: 9 }, buildFormat(SCOPE.LOT, defaultSettings(SCOPE.LOT)).columns);
    const { rows } = parseLedgerRows([{ cells, excelRowNumber: 7 }], format.columns);
    assert.equal(rows[0].machineNo, '');
    assert.equal(rows[0].qtyInDefault, '0');
});
