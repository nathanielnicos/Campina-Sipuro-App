'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLedgerRows, computeIdentityHash } = require('../../services/wms-ledger/ledgerParser');
const { FIELDS, IDENTITY_FIELDS, MAX_LEDGER_ROWS } = require('../../services/wms-ledger/ledgerRules');
const { BusinessError } = require('../../utils/businessError');
const { defaultColumns, makeCells, makeSheetRows } = require('./ledgerTestHelpers');

const parseOne = (overrides) => parseLedgerRows(makeSheetRows([overrides]), defaultColumns()).rows[0];

test('membaca semua kolom satu baris dengan benar', () => {
    const row = parseOne({});
    assert.equal(row.transDate, '2026-11-08 06:38:35');
    assert.equal(row.itemCode, 'FG-MC-00026');
    assert.equal(row.docSource, 'BATCHF1M2600033');
    assert.equal(row.transType, 'WIP Completion');
    assert.equal(row.lotNum, 'FM0-271107');
    assert.equal(row.status, 'INSPECT');
    assert.equal(row.expDate, '2027-11-07');
    assert.equal(row.qtyIn, 33480);
    assert.equal(row.qtyOut, 0);
    assert.equal(row.currentSub, 'RKT-PRO-01');
    assert.equal(row.toLoc, '---');
    assert.equal(row.createdBy, '53667 - Dinda Lestari');
    assert.equal(row.excelRowNumber, 7);
    assert.match(row.identityHash, /^[0-9a-f]{64}$/);
});

test('baris tanpa Trans Type (judul grup, SubTot, Grand Total) dilewati', () => {
    const columns = defaultColumns();
    const sheetRows = [
        { cells: ['Grand Total', undefined], excelRowNumber: 7 },
        { cells: ['Good Issue Sample RND', undefined], excelRowNumber: 8 },
        ...makeSheetRows([{}], columns, 9)
    ];
    const { rows, dataRowCount } = parseLedgerRows(sheetRows, columns);
    assert.equal(rows.length, 1);
    assert.equal(dataRowCount, 1);
    assert.equal(rows[0].excelRowNumber, 9);
});

test('teks dirapikan: spasi ganda, tepi, dan status huruf besar', () => {
    const row = parseOne({ CREATED_BY: '  53667  -   Dinda   Lestari ', STATUS: ' inspect ', ITEM: ' FG-MC-00026 ' });
    assert.equal(row.createdBy, '53667 - Dinda Lestari');
    assert.equal(row.status, 'INSPECT');
    assert.equal(row.itemCode, 'FG-MC-00026');
});

test('qty Primary teks atau angka sama, kosong dianggap 0', () => {
    assert.equal(parseOne({ QTY_IN: '33480' }).qtyIn, 33480);
    assert.equal(parseOne({ QTY_IN: '' }).qtyIn, 0);
    assert.equal(parseOne({ QTY_IN: undefined }).qtyIn, 0);
});

test('qty Default/Pallet: 30, "30.0" dan "30.0000" sama; desimal dipertahankan', () => {
    assert.equal(parseOne({ QTY_IN_DEFAULT: 30 }).qtyInDefault, '30');
    assert.equal(parseOne({ QTY_IN_DEFAULT: '30.0' }).qtyInDefault, '30');
    assert.equal(parseOne({ QTY_IN_DEFAULT: '30.0000' }).qtyInDefault, '30');
    assert.equal(parseOne({ QTY_IN_DEFAULT: 1.5 }).qtyInDefault, '1.5');
    assert.equal(parseOne({ QTY_IN_DEFAULT: '' }).qtyInDefault, '0');
    assert.equal(parseOne({ QTY_IN_PALLET: '0.00' }).qtyInPallet, '0');
});

test('hash identitas tidak berubah bila hanya Status, Exp Date, atau Item Desc yang berbeda', () => {
    const base = parseOne({});
    assert.equal(parseOne({ STATUS: 'GOOD' }).identityHash, base.identityHash);
    assert.equal(parseOne({ EXP_DATE: '08-Nov-2027' }).identityHash, base.identityHash);
    assert.equal(parseOne({ ITEM_DESC: 'NAMA BARU' }).identityHash, base.identityHash);
});

test('hash identitas berubah bila salah satu kolom identitas berbeda', () => {
    const base = parseOne({});
    const changed = {
        TRANS_DATE: '08-Nov-2026 06:38:36',
        ITEM: 'FG-MC-00027',
        DOC_SOURCE: 'BATCHF1M2600034',
        FROM_SUB: 'RKT-WHS-01',
        FROM_LOC: 'X1',
        TO_SUB: 'RKT-LAB-01',
        TO_LOC: 'X2',
        TRANS_TYPE: 'WIP Completion Return',
        LOT_NUMBER: 'FM0-271108',
        PALLET_NUM: 'P1',
        MACHINE_NO: 'M1',
        SUPPLIER_LOT_NO: 'S1',
        QTY_IN: 33481,
        QTY_IN_DEFAULT: 1,
        QTY_IN_PALLET: 1,
        QTY_OUT: 1,
        QTY_OUT_DEFAULT: 1,
        QTY_OUT_PALLET: 1,
        UOM: 'CTN',
        CURRENT_SUB: 'RKT-WHS-01',
        TRANSFER_ORG: 'B52',
        SHIPMENT_NUM: 'DO-1',
        CREATED_BY: 'lain'
    };
    // Semua kolom identitas tercakup dalam daftar uji ini
    assert.deepEqual(Object.keys(changed).sort(), IDENTITY_FIELDS.map((f) => f.key).sort());
    for (const [key, value] of Object.entries(changed)) {
        const hash = parseOne({ [key]: value }).identityHash;
        assert.notEqual(hash, base.identityHash, `kolom ${key} harus memengaruhi hash`);
    }
});

test('baris sama menghasilkan hash sama, urutan baris di file tidak berpengaruh', () => {
    const columns = defaultColumns();
    const a = makeSheetRows([{ QTY_IN: 10 }, { QTY_IN: 20 }, { QTY_IN: 30 }], columns);
    const b = [a[2], a[0], a[1]];
    const hashesA = parseLedgerRows(a, columns).rows.map((r) => r.identityHash).sort();
    const hashesB = parseLedgerRows(b, columns).rows.map((r) => r.identityHash).sort();
    assert.deepEqual(hashesA, hashesB);
});

test('computeIdentityHash konsisten untuk objek baris yang sama', () => {
    const row = parseOne({});
    assert.equal(computeIdentityHash(row), row.identityHash);
});

const expectBusinessError = (fn, pattern, status) => {
    assert.throws(fn, (error) => {
        assert.ok(error instanceof BusinessError);
        assert.match(error.message, pattern);
        if (status) assert.equal(error.status, status);
        return true;
    });
};

test('tanggal tidak terbaca menghentikan proses dengan nomor baris Excel', () => {
    const columns = defaultColumns();
    const sheetRows = makeSheetRows([{}, { TRANS_DATE: 'bukan tanggal' }], columns, 20);
    expectBusinessError(() => parseLedgerRows(sheetRows, columns), /row 21: Trans Date cannot be read as a date/, 422);
});

test('qty Primary desimal, negatif, atau bukan angka menghentikan proses', () => {
    const columns = defaultColumns();
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ QTY_IN: 1.5 }], columns), columns), /Qty In \(Primary\) is not a whole number/);
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ QTY_IN: -5 }], columns), columns), /Qty In \(Primary\) is negative/);
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ QTY_OUT: 'abc' }], columns), columns), /Qty Out \(Primary\) is not a whole number/);
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ QTY_IN_DEFAULT: 'abc' }], columns), columns), /Qty In \(Default\) is not a number/);
});

test('item atau lot kosong pada baris data menghentikan proses', () => {
    const columns = defaultColumns();
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ LOT_NUMBER: '' }], columns), columns), /Lot Num is empty/);
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ ITEM: '  ' }], columns), columns), /Item is empty/);
});

test('teks terlalu panjang menghentikan proses', () => {
    const columns = defaultColumns();
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{ CURRENT_SUB: 'X'.repeat(51) }], columns), columns), /Current Sub is longer than 50 characters/);
});

test('pesan kesalahan menyebut jumlah dan maksimal 5 baris pertama', () => {
    const columns = defaultColumns();
    const sheetRows = makeSheetRows(Array.from({ length: 8 }, () => ({ TRANS_DATE: 'x' })), columns, 10);
    assert.throws(() => parseLedgerRows(sheetRows, columns), (error) => {
        assert.match(error.message, /^8 data row\(s\) could not be read/);
        assert.match(error.message, /and 3 more rows/);
        assert.equal(error.details.firstProblemRows.length, 5);
        return true;
    });
});

test('kolom wajib yang belum dipetakan ditolak dengan pesan jelas', () => {
    const columns = defaultColumns();
    delete columns.LOT_NUMBER;
    expectBusinessError(() => parseLedgerRows(makeSheetRows([{}], defaultColumns()), columns), /missing required ledger columns: Lot Num/, 500);
});

test('kolom opsional yang tidak dipetakan dianggap kosong', () => {
    const columns = defaultColumns();
    const sheetRows = makeSheetRows([{}], columns);
    delete columns.FROM_SUB;
    delete columns.MACHINE_NO;
    const { rows } = parseLedgerRows(sheetRows, columns);
    assert.equal(rows[0].fromSub, '');
    assert.equal(rows[0].machineNo, '');
});

test('melebihi batas baris per file ditolak', () => {
    const columns = defaultColumns();
    const cells = makeCells({}, columns);
    const sheetRows = Array.from({ length: MAX_LEDGER_ROWS + 1 }, (_, i) => ({ cells, excelRowNumber: i + 7 }));
    expectBusinessError(() => parseLedgerRows(sheetRows, columns), new RegExp(`maximum allowed per ledger upload is ${MAX_LEDGER_ROWS}`), 422);
});

test('semua field punya properti unik dan kolom database unik', () => {
    assert.equal(new Set(FIELDS.map((f) => f.prop)).size, FIELDS.length);
    assert.equal(new Set(FIELDS.map((f) => f.column)).size, FIELDS.length);
    assert.equal(new Set(FIELDS.map((f) => f.key)).size, FIELDS.length);
    assert.equal(new Set(FIELDS.map((f) => f.defaultColumn)).size, FIELDS.length);
});
