'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const xlsx = require('xlsx');
const support = require('../../services/wms-ledger/ledgerUploadSupport');
const { makeCells } = require('./ledgerTestHelpers');

const norm = (sql) => sql.replace(/\s+/g, ' ').trim();

// Berkas Excel sungguhan: 6 baris judul (timestamp di I1), data mulai baris 7
const buildFile = (rows) => {
    const header = [[], [], [], [], [], []];
    // Kolom A harus berisi sesuatu (judul laporan), seperti file asli; bila kosong seluruhnya, pembaca sheet menggeser indeks kolom
    header[0][0] = 'RORCWMS06';
    header[0][8] = 'Proses : 21 Dec 2026 08:00:00';
    const sheet = xlsx.utils.aoa_to_sheet([...header, ...rows.map((o) => makeCells(o))]);
    const book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, sheet, 'S');
    return xlsx.write(book, { type: 'buffer', bookType: 'xlsx' });
};

const fakeDb = ({ products = [{ id_product: 1, product_code: 'FG-MC-00026' }], ledgerRows = [], registered = [], info = [] } = {}) => {
    const calls = [];
    return {
        calls,
        query: async (sql, params) => {
            const text = norm(sql);
            calls.push({ sql: text, params });
            if (/FROM upload_format_settings/.test(text)) return [[]];
            if (/FROM upload_trans_types/.test(text)) return [registered.map((t) => ({ trans_type: t }))];
            if (text.startsWith('SELECT id_product, product_code FROM products')) return [products];
            if (/FROM wms_ledger WHERE id IN/.test(text)) return [info];
            if (/FROM wms_ledger/.test(text)) { const h = new Set(params[0]); return [ledgerRows.filter((r) => h.has(r.row_hash))]; }
            if (/^INSERT INTO wms_ledger_uploads/.test(text)) return [{ insertId: 21 }];
            return [{ affectedRows: 1 }];
        }
    };
};

test('sidik gabungan: bolak-balik; tanpa ledger tetap sidik alokasi saja', () => {
    assert.equal(support.joinFingerprint('abc', null), 'abc');
    assert.equal(support.joinFingerprint('abc', { fingerprint: 'def' }), 'abc~def');
    assert.deepEqual(support.splitFingerprint('abc~def', true), { allocation: 'abc', ledger: 'def' });
    assert.deepEqual(support.splitFingerprint('abc', false), { allocation: 'abc', ledger: null });
    // pratinjau dibuat saat saklar mati lalu commit saat menyala: bagian ledger kosong, tidak akan cocok
    assert.deepEqual(support.splitFingerprint('abc', true), { allocation: 'abc', ledger: '' });
    // pratinjau dibuat saat saklar menyala lalu commit saat mati: bagian alokasi tidak akan cocok
    assert.notEqual(support.splitFingerprint('abc~def', false).allocation, 'abc');
});

test('pilihan Exp Date: bawaan tidak menimpa; hanya "apply" yang menimpa; Status selalu ditimpa', () => {
    const plan = { newRows: [], changes: [
        { ledgerId: 1, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' },
        { ledgerId: 2, field: 'EXP_DATE', oldValue: '2027-01-01', newValue: '2027-02-01' }
    ] };
    for (const choice of [undefined, '', 'skip', 'APAPUN']) {
        assert.deepEqual(support.selectChangesToApply(plan, choice).changes.map((c) => c.field), ['STATUS'], String(choice));
    }
    for (const choice of ['apply', ' APPLY ']) assert.equal(support.selectChangesToApply(plan, choice).changes.length, 2);
    assert.equal(plan.changes.length, 2, 'rencana asli tidak diubah');
});

test('hasLedgerWork: null, kosong, ada baris baru, ada perubahan', () => {
    assert.equal(support.hasLedgerWork(null), false);
    assert.equal(support.hasLedgerWork({ newRows: [], changes: [] }), false);
    assert.equal(support.hasLedgerWork({ newRows: [{}], changes: [] }), true);
    assert.equal(support.hasLedgerWork({ newRows: [], changes: [{}] }), true);
});

test('pemberitahuan trans type: hanya yang belum terdaftar DAN satu arah; terdaftar atau dua arah tidak diberitahukan', () => {
    const byType = [
        { transType: 'WIP Completion', rowCount: 3, qtyIn: 30, qtyOut: 0 },
        { transType: 'Account Alias Receipt', rowCount: 2, qtyIn: 20, qtyOut: 0 },
        { transType: 'Misc Issue', rowCount: 1, qtyIn: 0, qtyOut: 5 },
        { transType: 'Move Order Transfer', rowCount: 4, qtyIn: 40, qtyOut: 40 },
        { transType: 'Cycle Count', rowCount: 1, qtyIn: 0, qtyOut: 0 }
    ];
    const registered = new Set(['wip completion']);
    assert.deepEqual(support.findUnregisteredOneDirectionTypes(byType, registered), [
        { transType: 'Account Alias Receipt', rowCount: 2, qtyIn: 20, qtyOut: 0 },
        { transType: 'Misc Issue', rowCount: 1, qtyIn: 0, qtyOut: 5 }
    ]);
});

test('loadLedgerPlanForFile: membaca berkas Excel dengan format LOT (26 kolom) dan hanya SELECT', async () => {
    const db = fakeDb();
    const plan = await support.loadLedgerPlanForFile(db, buildFile([{}, { ITEM: 'FG-ZZ-00001' }, { QTY_IN: 5 }]));
    assert.equal(plan.rowsInFile, 3);
    assert.equal(plan.rowsRegistered, 2);
    assert.equal(plan.rowsUnregistered, 1);
    assert.equal(plan.newRows.length, 2);
    assert.equal(plan.newRows[0].currentSub, 'RKT-PRO-01');
    assert.ok(db.calls.every((c) => c.sql.startsWith('SELECT')));
    assert.deepEqual(db.calls.find((c) => /FROM upload_format_settings/.test(c.sql)).params, ['LOT']);
});

test('describeLedgerPlan: hitungan, jenis tak terdaftar satu arah, contoh perubahan dengan item dan lot', async () => {
    const file = buildFile([{ STATUS: 'INSPECT' }, { TRANS_TYPE: 'Misc Receipt', QTY_IN: 7, STATUS: 'GOOD' }]);
    const first = await support.loadLedgerPlanForFile(fakeDb(), file);
    const ledgerRows = first.newRows.map((r, i) => ({ id: i + 1, row_hash: r.identityHash, dup_seq: r.dupSeq, status: 'INSPECT', exp_date: r.expDate }));
    // baris kedua tersimpan dengan Status lama; baris pertama sama persis
    const db = fakeDb({
        ledgerRows,
        registered: ['WIP Completion'],
        info: [{ id: 2, item_code: 'FG-MC-00026', lot_num: 'FM0-271107', trans_type: 'Misc Receipt' }]
    });
    const plan = await support.loadLedgerPlanForFile(db, file);
    const view = await support.describeLedgerPlan(db, plan);
    assert.equal(view.enabled, true);
    assert.equal(view.newCount, 0);
    assert.equal(view.sameCount, 1);
    assert.equal(view.changedCount, 1);
    assert.equal(view.statusChangeCount, 1);
    assert.equal(view.expDateChangeCount, 0);
    assert.deepEqual(view.sampleChanges, [{ field: 'STATUS', itemCode: 'FG-MC-00026', lotNum: 'FM0-271107', transType: 'Misc Receipt', oldValue: 'INSPECT', newValue: 'GOOD' }]);

    const fresh = await support.loadLedgerPlanForFile(fakeDb({ registered: ['WIP Completion'] }), file);
    const freshView = await support.describeLedgerPlan(fakeDb({ registered: ['WIP Completion'] }), fresh);
    assert.equal(freshView.newCount, 2);
    assert.deepEqual(freshView.unregisteredTransTypes, [{ transType: 'Misc Receipt', rowCount: 1, qtyIn: 7, qtyOut: 0 }]);
    assert.equal(JSON.stringify(freshView).includes('identityHash'), false, 'baris mentah tidak ikut dikirim ke layar');
});

test('commitLedger: sumber dan mode tercatat; perubahan Exp Date yang dilewati dihitung', async () => {
    const plan = {
        rowsInFile: 3, rowsRegistered: 3, rowsUnregistered: 0, sameCount: 1, ledgerSurplus: 0, newRows: [], newRowsByTransType: [],
        changes: [
            { ledgerId: 5, field: 'STATUS', oldValue: 'INSPECT', newValue: 'GOOD' },
            { ledgerId: 6, field: 'EXP_DATE', oldValue: '2027-01-01', newValue: '2027-02-01' }
        ]
    };
    const db = fakeDb();
    const result = await support.commitLedger(db, plan, { source: 'DO', fileName: 'f.xlsx', processTimestamp: 'TS', fileHash: 'H', userId: 4 });
    assert.equal(result.uploadId, 21);
    assert.equal(result.rowsChanged, 1);
    assert.equal(result.expDateChangesSkipped, 1);
    const log = db.calls.find((c) => /^INSERT INTO wms_ledger_uploads/.test(c.sql));
    assert.ok(log.params.includes('DO') && log.params.includes('NORMAL'));
    assert.ok(!db.calls.some((c) => /SET exp_date/.test(c.sql)));
});
