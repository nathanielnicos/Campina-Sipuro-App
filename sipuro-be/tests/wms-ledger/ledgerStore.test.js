'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const store = require('../../services/wms-ledger/ledgerStore');
const { FIELDS, INSERT_COLUMNS } = require('../../services/wms-ledger/ledgerRules');

// Koneksi palsu: mencatat semua query, jawaban SELECT diambil dari handler
const fakeConnection = (handler = () => [[]]) => {
    const calls = [];
    return {
        calls,
        query: async (sql, params) => {
            calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            return handler(sql, params, calls.length);
        }
    };
};

const sampleRow = (n, extra = {}) => {
    const row = { identityHash: `hash${n}`, dupSeq: 1, idProduct: 9 };
    for (const f of FIELDS) row[f.prop] = f.type === 'QTY_WHOLE' ? 0 : (f.type === 'QTY_DECIMAL' ? '0' : '');
    return { ...row, transDate: '2026-11-08 06:38:35', itemCode: 'FG-X', transType: 'WIP Completion', lotNum: 'L1', status: 'GOOD', ...extra };
};

test('loadProductIdByCode membentuk peta kode -> id', async () => {
    const conn = fakeConnection(() => [[{ id_product: 1, product_code: 'FG-A' }, { id_product: 2, product_code: 'FG-B' }]]);
    const map = await store.loadProductIdByCode(conn);
    assert.equal(map.get('FG-A'), 1);
    assert.equal(map.get('FG-B'), 2);
    assert.match(conn.calls[0].sql, /FROM products/);
});

test('loadStoredByHash memecah 1.200 hash menjadi 3 query (500, 500, 200) dan mengelompokkan hasil', async () => {
    const hashes = Array.from({ length: 1200 }, (_, i) => `h${i}`);
    const conn = fakeConnection((sql, params, n) => (n === 1
        ? [[{ id: 5, row_hash: 'h1', dup_seq: 2, status: 'GOOD', exp_date: '2027-01-01' }, { id: 4, row_hash: 'h1', dup_seq: 1, status: null, exp_date: null }]]
        : [[]]));
    const map = await store.loadStoredByHash(conn, hashes);
    assert.equal(conn.calls.length, 3);
    assert.deepEqual(conn.calls.map((c) => c.params[0].length), [500, 500, 200]);
    assert.equal(map.get('h1').length, 2);
    assert.deepEqual(map.get('h1')[1], { id: 4, dupSeq: 1, status: '', expDate: '' });
    assert.match(conn.calls[0].sql, /DATE_FORMAT\(exp_date/);
});

test('loadStoredByHash membuang hash ganda dan tidak membuat query bila kosong', async () => {
    const conn = fakeConnection();
    await store.loadStoredByHash(conn, ['a', 'a', 'b']);
    assert.deepEqual(conn.calls[0].params[0], ['a', 'b']);
    const empty = fakeConnection();
    await store.loadStoredByHash(empty, []);
    assert.equal(empty.calls.length, 0);
});

test('insertUploadLog menyimpan jumlah dan mengembalikan id', async () => {
    const conn = fakeConnection(() => [{ insertId: 42 }]);
    const id = await store.insertUploadLog(conn, {
        fileName: 'a.xlsx', processTimestamp: 'Proses : 10 Nov 2026', fileHash: 'f'.repeat(64), mode: 'NORMAL', source: 'LOT', userId: 3,
        counts: { rowsInFile: 10, rowsUnregistered: 2, rowsInserted: 5, rowsSame: 3, rowsChanged: 0 }
    });
    assert.equal(id, 42);
    assert.deepEqual(conn.calls[0].params, ['a.xlsx', 'Proses : 10 Nov 2026', 'f'.repeat(64), 'NORMAL', 'LOT', 10, 2, 5, 3, 0, 3]);
});

test('insertNewRows: 1.100 baris menjadi 3 INSERT, urutan nilai sama dengan INSERT_COLUMNS, kosong menjadi NULL', async () => {
    const rows = Array.from({ length: 1100 }, (_, i) => sampleRow(i, { dupSeq: 2 }));
    const conn = fakeConnection();
    await store.insertNewRows(conn, 77, rows);
    assert.equal(conn.calls.length, 3);
    assert.deepEqual(conn.calls.map((c) => c.params[0].length), [500, 500, 100]);

    const first = conn.calls[0].params[0][0];
    assert.equal(first.length, INSERT_COLUMNS.length);
    assert.equal(first[INSERT_COLUMNS.indexOf('row_hash')], 'hash0');
    assert.equal(first[INSERT_COLUMNS.indexOf('dup_seq')], 2);
    assert.equal(first[INSERT_COLUMNS.indexOf('upload_id')], 77);
    assert.equal(first[INSERT_COLUMNS.indexOf('id_product')], 9);
    assert.equal(first[INSERT_COLUMNS.indexOf('lot_num')], 'L1');
    assert.equal(first[INSERT_COLUMNS.indexOf('doc_source')], null);
    assert.equal(first[INSERT_COLUMNS.indexOf('exp_date')], null);
    assert.equal(first[INSERT_COLUMNS.indexOf('qty_in')], 0);
    assert.match(conn.calls[0].sql, /^INSERT INTO wms_ledger \(row_hash, dup_seq, upload_id, id_product, /);
});

test('insertNewRows tanpa baris tidak membuat query', async () => {
    const conn = fakeConnection();
    await store.insertNewRows(conn, 1, []);
    assert.equal(conn.calls.length, 0);
});

test('applyChanges mengelompokkan UPDATE per nilai baru dan mencatat riwayat', async () => {
    const changes = [
        { ledgerId: 1, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' },
        { ledgerId: 2, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' },
        { ledgerId: 3, field: 'STATUS', oldValue: 'GOOD', newValue: 'HOLD' },
        { ledgerId: 3, field: 'EXP_DATE', oldValue: '', newValue: '2028-01-01' }
    ];
    const conn = fakeConnection();
    await store.applyChanges(conn, 55, changes);

    const updates = conn.calls.filter((c) => c.sql.startsWith('UPDATE wms_ledger'));
    assert.equal(updates.length, 3);
    const toGood = updates.find((c) => c.params[0] === 'GOOD');
    assert.deepEqual(toGood.params[1], [1, 2]);
    assert.match(toGood.sql, /SET status = \?/);
    const expUpdate = updates.find((c) => c.sql.includes('exp_date'));
    assert.deepEqual(expUpdate.params, ['2028-01-01', [3]]);

    const history = conn.calls.find((c) => c.sql.startsWith('INSERT INTO wms_ledger_changes'));
    assert.equal(history.params[0].length, 4);
    assert.deepEqual(history.params[0][3], [3, 'EXP_DATE', null, '2028-01-01', 55]);
});

test('applyChanges tanpa perubahan tidak membuat query', async () => {
    const conn = fakeConnection();
    await store.applyChanges(conn, 1, []);
    assert.equal(conn.calls.length, 0);
});

test('applyChanges: Exp Date dikosongkan disimpan sebagai NULL', async () => {
    const conn = fakeConnection();
    await store.applyChanges(conn, 1, [{ ledgerId: 9, field: 'EXP_DATE', oldValue: '2027-01-01', newValue: '' }]);
    assert.deepEqual(conn.calls[0].params, [null, [9]]);
});
