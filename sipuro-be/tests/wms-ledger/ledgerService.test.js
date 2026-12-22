'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isLedgerEnabled, buildLedgerPlan, applyLedgerPlan, summarizeTransTypes } = require('../../services/wms-ledger/ledgerService');
const { defaultColumns, makeSheetRows } = require('./ledgerTestHelpers');

// Pool palsu: products dan wms_ledger dijawab dari data uji, penulisan dicatat
const fakeDb = ({ products = [], ledgerRows = [] } = {}) => {
    const calls = [];
    return {
        calls,
        query: async (sql, params) => {
            const text = sql.replace(/\s+/g, ' ').trim();
            calls.push({ sql: text, params });
            if (text.startsWith('SELECT id_product, product_code FROM products')) return [products];
            if (text.includes('FROM wms_ledger')) {
                const hashes = new Set(params[0]);
                return [ledgerRows.filter((r) => hashes.has(r.row_hash))];
            }
            if (text.startsWith('INSERT INTO wms_ledger_uploads')) return [{ insertId: 11 }];
            return [{}];
        }
    };
};

const PRODUCTS = [{ id_product: 1, product_code: 'FG-MC-00026' }];

test('saklar LEDGER_ENABLED: bawaan mati, hanya "true" yang menyalakan', () => {
    assert.equal(isLedgerEnabled({}), false);
    assert.equal(isLedgerEnabled({ LEDGER_ENABLED: '' }), false);
    assert.equal(isLedgerEnabled({ LEDGER_ENABLED: 'false' }), false);
    assert.equal(isLedgerEnabled({ LEDGER_ENABLED: '1' }), false);
    assert.equal(isLedgerEnabled({ LEDGER_ENABLED: 'true' }), true);
    assert.equal(isLedgerEnabled({ LEDGER_ENABLED: ' TRUE ' }), true);
});

test('item yang tidak terdaftar dilewati dan dilaporkan, item terdaftar masuk rencana', async () => {
    const db = fakeDb({ products: PRODUCTS });
    const sheetRows = makeSheetRows([{}, { ITEM: 'FG-ZZ-00001' }, { ITEM: 'FG-ZZ-00001', QTY_IN: 1 }, { QTY_IN: 5 }]);
    const plan = await buildLedgerPlan(db, { sheetRows, columns: defaultColumns() });
    assert.equal(plan.rowsInFile, 4);
    assert.equal(plan.rowsRegistered, 2);
    assert.equal(plan.rowsUnregistered, 2);
    assert.deepEqual(plan.unregisteredItems, [{ itemCode: 'FG-ZZ-00001', rowCount: 2 }]);
    assert.equal(plan.newRows.length, 2);
    assert.equal(plan.newRows[0].idProduct, 1);
    assert.equal(plan.sameCount, 0);
});

test('buildLedgerPlan tidak menulis apa pun (hanya SELECT)', async () => {
    const db = fakeDb({ products: PRODUCTS });
    await buildLedgerPlan(db, { sheetRows: makeSheetRows([{}]), columns: defaultColumns() });
    assert.ok(db.calls.every((c) => c.sql.startsWith('SELECT')));
});

test('file diunggah dua kali: rencana kedua tidak punya baris baru', async () => {
    const columns = defaultColumns();
    const sheetRows = makeSheetRows([{ QTY_IN: 1 }, { QTY_IN: 1 }, { QTY_IN: 2 }], columns);

    const first = await buildLedgerPlan(fakeDb({ products: PRODUCTS }), { sheetRows, columns });
    assert.equal(first.newRows.length, 3);

    // Ledger sekarang berisi hasil rencana pertama
    const ledgerRows = first.newRows.map((r, i) => ({ id: i + 1, row_hash: r.identityHash, dup_seq: r.dupSeq, status: r.status, exp_date: r.expDate }));
    const second = await buildLedgerPlan(fakeDb({ products: PRODUCTS, ledgerRows }), { sheetRows: [...sheetRows].reverse(), columns });
    assert.equal(second.newRows.length, 0);
    assert.equal(second.sameCount, 3);
    assert.equal(second.changes.length, 0);
    assert.notEqual(second.fingerprint, first.fingerprint);
});

test('perubahan Status terdeteksi sebagai penimpaan', async () => {
    const columns = defaultColumns();
    const first = await buildLedgerPlan(fakeDb({ products: PRODUCTS }), { sheetRows: makeSheetRows([{ STATUS: 'INSPECT' }], columns), columns });
    const ledgerRows = first.newRows.map((r, i) => ({ id: i + 1, row_hash: r.identityHash, dup_seq: r.dupSeq, status: r.status, exp_date: r.expDate }));
    const plan = await buildLedgerPlan(fakeDb({ products: PRODUCTS, ledgerRows }), { sheetRows: makeSheetRows([{ STATUS: 'GOOD' }], columns), columns });
    assert.equal(plan.newRows.length, 0);
    assert.deepEqual(plan.changes, [{ ledgerId: 1, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' }]);
});

test('summarizeTransTypes menjumlah baris dan qty per trans type', () => {
    const summary = summarizeTransTypes([
        { transType: 'B', qtyIn: 5, qtyOut: 0 },
        { transType: 'A', qtyIn: 0, qtyOut: 3 },
        { transType: 'B', qtyIn: 7, qtyOut: 0 }
    ]);
    assert.deepEqual(summary, [
        { transType: 'A', rowCount: 1, qtyIn: 0, qtyOut: 3 },
        { transType: 'B', rowCount: 2, qtyIn: 12, qtyOut: 0 }
    ]);
});

test('applyLedgerPlan: log unggah ditulis lebih dulu, lalu baris baru, lalu perubahan', async () => {
    const db = fakeDb({ products: PRODUCTS });
    const columns = defaultColumns();
    const plan = await buildLedgerPlan(db, { sheetRows: makeSheetRows([{ QTY_IN: 1 }, { QTY_IN: 2 }], columns), columns });
    plan.changes.push({ ledgerId: 99, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' });

    const conn = fakeDb();
    const result = await applyLedgerPlan(conn, plan, { fileName: 'f.xlsx', processTimestamp: 'T', fileHash: 'h', mode: 'LEDGER_ONLY', source: 'DO', userId: 4 });

    const order = conn.calls.map((c) => c.sql.split(' ').slice(0, 3).join(' '));
    assert.deepEqual(order, [
        'INSERT INTO wms_ledger_uploads',
        'INSERT INTO wms_ledger',
        'UPDATE wms_ledger SET',
        'INSERT INTO wms_ledger_changes'
    ]);
    assert.deepEqual(result, { uploadId: 11, rowsInFile: 2, rowsUnregistered: 0, rowsInserted: 2, rowsSame: 0, rowsChanged: 1 });
    assert.equal(conn.calls[0].params[3], 'LEDGER_ONLY');
    assert.equal(conn.calls[0].params[4], 'DO');
    assert.equal(conn.calls[1].params[0][0][2], 11);
});
