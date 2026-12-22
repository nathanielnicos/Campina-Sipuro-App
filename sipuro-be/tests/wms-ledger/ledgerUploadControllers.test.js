'use strict';

// Controller unggah lot dan unggah DO dengan LEDGER_ENABLED=true: pratinjau, sidik gabungan, commit bersama ledger.
// Alokasi/DO dan commit-nya diganti tiruan (sudah diuji di berkas lain); modul ledger, format upload, dan pembaca Excel asli.
process.env.LEDGER_ENABLED = 'true';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const xlsx = require('xlsx');
const { makeCells } = require('./ledgerTestHelpers');

const norm = (sql) => sql.replace(/\s+/g, ' ').trim();

let events = [];
let state;
const answer = (sql, params) => {
    const text = norm(sql);
    events.push({ sql: text, params });
    if (/GET_LOCK/.test(text)) return [[{ acquired: 1 }]];
    if (/FROM employees/.test(text)) return [[{ id: params[0] }]];
    if (/FROM (production_lot|delivery_order)_upload_logs/.test(text)) return [[]];
    if (/FROM upload_format_settings/.test(text)) return [[]];
    if (/FROM upload_trans_types/.test(text)) return [state.registered.map((t) => ({ trans_type: t }))];
    if (text.startsWith('SELECT id_product, product_code FROM products')) return [state.products];
    if (/FROM wms_ledger WHERE id IN/.test(text)) return [state.info];
    if (/FROM wms_ledger/.test(text)) { const h = new Set(params[0]); return [state.ledgerRows.filter((r) => h.has(r.row_hash))]; }
    if (/^INSERT INTO wms_ledger_uploads/.test(text)) return [{ insertId: 31 }];
    if (/^(INSERT|UPDATE)/.test(text)) return [{ affectedRows: 1 }];
    return [[]];
};
const connection = {
    query: async (sql, params) => answer(sql, params),
    beginTransaction: async () => events.push({ sql: 'BEGIN' }),
    commit: async () => events.push({ sql: 'COMMIT' }),
    rollback: async () => events.push({ sql: 'ROLLBACK' }),
    release: () => {}
};
const fakeDb = { getConnection: async () => connection, query: async (sql, params) => answer(sql, params) };

let lot; let delivery;
const calls = { lotCommit: 0, doCommit: 0 };
const originalLoad = Module._load;
Module._load = function patched(request) {
    if (request.endsWith('/config/db')) return { sipuroDb: fakeDb };
    if (request.endsWith('/uploadTransTypeLoader')) return { loadRuleFinder: async () => () => undefined };
    if (request.endsWith('/lotUploadParser')) return { parseProductionExcel: () => ({ processTimestamp: 'TS', fileHash: 'HASH', rawRows: [] }) };
    if (request.endsWith('/lotAllocationCalculator')) return { calculateLotFifoAllocation: () => lot.calculation, computeAllocationFingerprint: () => lot.fingerprint };
    if (request.endsWith('/lotContextLoader')) return { loadProductionLotContext: async () => ({ existingHashes: [], openPoDetails: [], allProducts: [], context: {} }) };
    if (request.endsWith('/lotCommitService')) return { commitProductionAllocationTransaction: async () => { calls.lotCommit += 1; return { uploadLogId: 7 }; } };
    if (request.endsWith('/deliveryOrderUploadParser')) return { parseDeliveryOrderExcel: () => ({ processTimestamp: 'TS', fileHash: 'HASH', rawRows: [] }) };
    if (request.endsWith('/deliveryOrderCalculator')) return { calculateDeliveryOrders: () => delivery.calculation, computeDeliveryFingerprint: () => delivery.fingerprint };
    if (request.endsWith('/deliveryOrderContextLoader')) return { loadDeliveryOrderContext: async () => ({ existingHashes: [], allProducts: [], stock: {} }) };
    if (request.endsWith('/deliveryOrderCommitService')) return { commitDeliveryOrderTransaction: async () => { calls.doCommit += 1; return { uploadLogId: 8 }; } };
    return originalLoad.apply(this, arguments);
};
const { previewExcelUpload } = require('../../controllers/production-lot/import/lotUploadPreviewController');
const { commitExcelAllocation } = require('../../controllers/production-lot/import/lotUploadCommitController');
const { previewDeliveryOrderUpload } = require('../../controllers/delivery-order/import/deliveryOrderUploadPreviewController');
const { commitDeliveryOrderUpload } = require('../../controllers/delivery-order/import/deliveryOrderUploadCommitController');

const buildFile = (rows) => {
    const header = [[], [], [], [], [], []];
    header[0][0] = 'RORCWMS06';
    header[0][8] = 'Proses : 21 Dec 2026 08:00:00';
    const sheet = xlsx.utils.aoa_to_sheet([...header, ...rows.map((o) => makeCells(o))]);
    const book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, sheet, 'S');
    return xlsx.write(book, { type: 'buffer', bookType: 'xlsx' });
};
const makeRes = () => {
    const res = { code: 200, body: null };
    res.status = (c) => { res.code = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    return res;
};
const req = (rows, body = {}) => ({ file: { buffer: buildFile(rows), originalname: 'wms06.xlsx' }, body, user: { id: 4 } });

const FILE_ROWS = [
    { STATUS: 'GOOD' },
    { TRANS_TYPE: 'Misc Receipt', QTY_IN: 7, STATUS: 'GOOD' },
    { ITEM: 'FG-ZZ-00001' }
];
const writesOf = (re) => events.filter((e) => re.test(e.sql || ''));

test.beforeEach(() => {
    events = []; calls.lotCommit = 0; calls.doCommit = 0;
    state = { products: [{ id_product: 1, product_code: 'FG-MC-00026' }], ledgerRows: [], registered: ['WIP Completion'], info: [] };
    lot = { calculation: { previewResults: [{ g: 1 }], newRows: [] }, fingerprint: 'ALLOC' };
    delivery = { calculation: { canSave: true, doLines: [{ a: 1 }], returnLines: [], categorizedDetails: { newRows: [] }, summary: {} }, fingerprint: 'DOFP' };
});
const originalError = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = originalError; });

test('pratinjau lot: blok ledger, sidik gabungan, item tak terdaftar, jenis satu arah tak terdaftar; tidak ada penulisan', async () => {
    const res = makeRes();
    await previewExcelUpload(req(FILE_ROWS), res);
    assert.equal(res.code, 200);
    const d = res.body.data;
    assert.match(d.fingerprint, /^ALLOC~[0-9a-f]{64}$/);
    assert.equal(d.ledger.newCount, 2);
    assert.equal(d.ledger.rowsUnregistered, 1);
    assert.deepEqual(d.ledger.unregisteredItems, [{ itemCode: 'FG-ZZ-00001', rowCount: 1 }]);
    assert.deepEqual(d.ledger.unregisteredTransTypes, [{ transType: 'Misc Receipt', rowCount: 1, qtyIn: 7, qtyOut: 0 }]);
    assert.equal(writesOf(/^(INSERT|UPDATE|DELETE)/).length, 0);
});

test('commit lot: sidik dari pratinjau dipakai apa adanya; alokasi dan ledger sama-sama disimpan dalam satu transaksi', async () => {
    const preview = makeRes();
    await previewExcelUpload(req(FILE_ROWS), preview);
    events = [];
    const res = makeRes();
    await commitExcelAllocation(req(FILE_ROWS, { fingerprint: preview.body.data.fingerprint }), res);

    assert.equal(res.code, 200);
    assert.equal(calls.lotCommit, 1);
    assert.equal(res.body.data.uploadLogId, 7);
    assert.equal(res.body.data.ledger.rowsInserted, 2);
    assert.equal(res.body.data.ledger.uploadId, 31);
    const log = writesOf(/^INSERT INTO wms_ledger_uploads/)[0];
    assert.ok(log.params.includes('LOT') && log.params.includes('NORMAL'));
    assert.equal(writesOf(/^INSERT INTO wms_ledger \(/).length, 1);
    const order = events.map((e) => e.sql);
    assert.ok(order.indexOf('BEGIN') < order.findIndex((q) => /^INSERT INTO wms_ledger_uploads/.test(q)));
    assert.ok(order.findIndex((q) => /^INSERT INTO wms_ledger \(/.test(q)) < order.indexOf('COMMIT'));
});

test('commit lot: sidik ledger berubah sejak pratinjau (ledger terisi pihak lain) -> 409, tidak ada penulisan', async () => {
    const preview = makeRes();
    await previewExcelUpload(req(FILE_ROWS), preview);

    // Sementara itu seseorang sudah menyimpan baris pertama ke ledger
    const plan = await require('../../services/wms-ledger/ledgerUploadSupport').loadLedgerPlanForFile(fakeDb, req(FILE_ROWS).file.buffer);
    const first = plan.newRows[0];
    state.ledgerRows = [{ id: 1, row_hash: first.identityHash, dup_seq: first.dupSeq, status: first.status, exp_date: first.expDate }];

    events = [];
    const res = makeRes();
    await commitExcelAllocation(req(FILE_ROWS, { fingerprint: preview.body.data.fingerprint }), res);
    assert.equal(res.code, 409);
    assert.match(res.body.message, /changed since the preview/);
    assert.equal(calls.lotCommit, 0);
    assert.equal(writesOf(/^(INSERT|UPDATE)/).length, 0);
    assert.ok(events.some((e) => e.sql === 'ROLLBACK'));
});

test('commit lot: pratinjau dibuat saat saklar mati (sidik tanpa bagian ledger) -> 409', async () => {
    const res = makeRes();
    await commitExcelAllocation(req(FILE_ROWS, { fingerprint: 'ALLOC' }), res);
    assert.equal(res.code, 409);
    assert.equal(calls.lotCommit, 0);
});

test('commit lot: alokasi kosong tetapi ledger punya baris baru -> tetap tersimpan (hanya ledger), tanpa log alokasi', async () => {
    lot.calculation = { previewResults: [], newRows: [] };
    const preview = makeRes();
    await previewExcelUpload(req(FILE_ROWS), preview);
    const res = makeRes();
    await commitExcelAllocation(req(FILE_ROWS, { fingerprint: preview.body.data.fingerprint }), res);
    assert.equal(res.code, 200);
    assert.equal(calls.lotCommit, 0);
    assert.equal(res.body.data.uploadLogId, null);
    assert.equal(res.body.data.savedLotCount, 0);
    assert.equal(res.body.data.ledger.rowsInserted, 2);
});

test('commit lot: alokasi kosong dan ledger tidak punya apa-apa (file sudah pernah masuk) -> 400', async () => {
    lot.calculation = { previewResults: [], newRows: [] };
    const plan = await require('../../services/wms-ledger/ledgerUploadSupport').loadLedgerPlanForFile(fakeDb, req(FILE_ROWS).file.buffer);
    state.ledgerRows = plan.newRows.map((r, i) => ({ id: i + 1, row_hash: r.identityHash, dup_seq: r.dupSeq, status: r.status, exp_date: r.expDate }));
    const preview = makeRes();
    await previewExcelUpload(req(FILE_ROWS), preview);
    assert.equal(preview.body.data.ledger.sameCount, 2);

    events = [];
    const res = makeRes();
    await commitExcelAllocation(req(FILE_ROWS, { fingerprint: preview.body.data.fingerprint }), res);
    assert.equal(res.code, 400);
    assert.match(res.body.message, /no valid lot allocation/);
    assert.equal(writesOf(/^(INSERT|UPDATE)/).length, 0);
});

test('Exp Date: tanpa pilihan tidak ditimpa; pilihan "apply" menimpa; Status selalu ditimpa', async () => {
    const rows = [{ STATUS: 'GOOD', EXP_DATE: '08-Nov-2028' }];
    const plan = await require('../../services/wms-ledger/ledgerUploadSupport').loadLedgerPlanForFile(fakeDb, req(rows).file.buffer);
    const r = plan.newRows[0];
    // tersimpan: Status INSPECT dan Exp Date lama
    state.ledgerRows = [{ id: 9, row_hash: r.identityHash, dup_seq: 1, status: 'INSPECT', exp_date: '2027-11-07' }];
    state.info = [{ id: 9, item_code: 'FG-MC-00026', lot_num: 'FM0-271107', trans_type: 'WIP Completion' }];

    const preview = makeRes();
    await previewExcelUpload(req(rows), preview);
    assert.equal(preview.body.data.ledger.statusChangeCount, 1);
    assert.equal(preview.body.data.ledger.expDateChangeCount, 1);
    const fp = preview.body.data.fingerprint;

    events = [];
    let res = makeRes();
    await commitExcelAllocation(req(rows, { fingerprint: fp }), res);
    assert.equal(res.code, 200);
    assert.equal(res.body.data.ledger.expDateChangesSkipped, 1);
    assert.ok(writesOf(/^UPDATE wms_ledger SET status/).length === 1);
    assert.equal(writesOf(/SET exp_date/).length, 0);

    events = [];
    res = makeRes();
    await commitExcelAllocation(req(rows, { fingerprint: fp, ledgerExpDate: 'apply' }), res);
    assert.equal(res.code, 200);
    assert.equal(res.body.data.ledger.expDateChangesSkipped, 0);
    assert.equal(writesOf(/SET exp_date/).length, 1);
});

test('DO: pratinjau dan commit memakai sidik gabungan; sumber ledger "DO"; hanya-ledger bila tidak ada DO baru', async () => {
    const preview = makeRes();
    await previewDeliveryOrderUpload(req(FILE_ROWS), preview);
    assert.match(preview.body.data.fingerprint, /^DOFP~[0-9a-f]{64}$/);
    assert.equal(preview.body.data.ledger.newCount, 2);

    events = [];
    let res = makeRes();
    await commitDeliveryOrderUpload(req(FILE_ROWS, { fingerprint: preview.body.data.fingerprint }), res);
    assert.equal(res.code, 200);
    assert.equal(calls.doCommit, 1);
    assert.ok(writesOf(/^INSERT INTO wms_ledger_uploads/)[0].params.includes('DO'));

    // File yang sama: ledger sekarang sudah terisi oleh commit tadi; tanpa DO baru -> 400
    const plan = await require('../../services/wms-ledger/ledgerUploadSupport').loadLedgerPlanForFile(fakeDb, req(FILE_ROWS).file.buffer);
    state.ledgerRows = plan.newRows.map((x, i) => ({ id: i + 1, row_hash: x.identityHash, dup_seq: x.dupSeq, status: x.status, exp_date: x.expDate }));
    delivery.calculation = { canSave: false, doLines: [], returnLines: [], categorizedDetails: { newRows: [] }, summary: {} };
    const again = makeRes();
    await previewDeliveryOrderUpload(req(FILE_ROWS), again);
    res = makeRes();
    await commitDeliveryOrderUpload(req(FILE_ROWS, { fingerprint: again.body.data.fingerprint }), res);
    assert.equal(res.code, 400);

    // Tanpa DO baru tetapi ledger punya baris baru -> tersimpan hanya ledger
    state.ledgerRows = [];
    const fresh = makeRes();
    await previewDeliveryOrderUpload(req(FILE_ROWS), fresh);
    res = makeRes();
    await commitDeliveryOrderUpload(req(FILE_ROWS, { fingerprint: fresh.body.data.fingerprint }), res);
    assert.equal(res.code, 200);
    assert.equal(res.body.data.uploadLogId, null);
    assert.equal(res.body.data.savedDoCount, 0);
    assert.equal(res.body.data.ledger.rowsInserted, 2);
});

test('kolom tanggal atau qty tidak terbaca -> pratinjau dan commit dihentikan 422, tidak ada penulisan', async () => {
    const bad = [{ TRANS_DATE: 'bukan tanggal' }];
    let res = makeRes();
    await previewExcelUpload(req(bad), res);
    assert.equal(res.code, 422);
    assert.match(res.body.message, /could not be read/);

    res = makeRes();
    await commitExcelAllocation(req(bad, { fingerprint: 'ALLOC~x' }), res);
    assert.equal(res.code, 422);
    assert.equal(writesOf(/^(INSERT|UPDATE)/).length, 0);
});
