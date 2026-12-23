'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

let actorExists = true;
let lockAcquired = 1;
let events = [];
let getConnectionCalls = 0;
let lot = { lot_id: 5, lot_number: 'L-1', id_product: 2, adjusted_qty: 20, product_code: 'FG-X' };
let insertError = null;

const connection = {
    query: async (sql, params) => {
        const s = sql.replace(/\s+/g, ' ').trim();
        events.push(['query', s, params]);
        if (/GET_LOCK/.test(s)) return [[{ acquired: lockAcquired }]];
        if (/FROM employees/.test(s)) return [actorExists ? [{ id: params[0] }] : []];
        if (/FROM lots l JOIN products p/.test(s)) return [[lot]];
        if (/FROM production_lot_upload_details/.test(s)) return [[{ net_all: '1000' }]];
        if (/FROM delivery_order_lots/.test(s)) return [[{ total: '600' }]];
        if (/FROM delivery_returns/.test(s)) return [[{ total: '100' }]];
        if (/FROM lot_delivery_adjustments/.test(s)) return [[{ total: '0' }]];
        if (/^INSERT INTO lot_delivery_adjustments/.test(s)) {
            if (insertError) throw insertError;
            return [{ insertId: 77 }];
        }
        return [[]];
    },
    beginTransaction: async () => events.push(['begin']),
    commit: async () => events.push(['commit']),
    rollback: async () => events.push(['rollback']),
    release: () => events.push(['release'])
};
const fakeDb = { getConnection: async () => { getConnectionCalls += 1; return connection; } };

const originalLoad = Module._load;
Module._load = function patched(request) {
    if (request.endsWith('/config/db')) return { sipuroDb: fakeDb };
    return originalLoad.apply(this, arguments);
};
const { createDeliveryAdjustment } = require('../../controllers/delivery-order/adjustment/deliveryOrderAdjustmentController');

const makeRes = () => {
    const res = { code: 200, body: null };
    res.status = (c) => { res.code = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    return res;
};
const makeReq = (body, over = {}) => ({ body, user: { id: 4 }, ...over });
const GOOD = { lotId: 5, qty: 120, note: 'Shipped 2023, not recorded' };
const inserts = () => events.filter((e) => e[0] === 'query' && /^INSERT INTO lot_delivery_adjustments/.test(e[1]));

test.beforeEach(() => {
    events = []; getConnectionCalls = 0; actorExists = true; lockAcquired = 1; insertError = null;
    lot = { lot_id: 5, lot_number: 'L-1', id_product: 2, adjusted_qty: 20, product_code: 'FG-X' };
});

const originalError = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = originalError; });

test('sukses: 201, pelaku dari token (userId body diabaikan), commit, pesan berformat ribuan gaya Indonesia', async () => {
    const res = makeRes();
    await createDeliveryAdjustment(makeReq({ ...GOOD, qty: 1200, userId: 999 }), res);
    // Sisa lot 520, jadi 1.200 ditolak; ulangi dengan qty yang muat
    assert.equal(res.code, 400);

    events = [];
    const ok = makeRes();
    await createDeliveryAdjustment(makeReq({ ...GOOD, userId: 999 }), ok);
    assert.equal(ok.code, 201);
    assert.equal(ok.body.success, true);
    assert.equal(ok.body.message, '120 pcs of lot L-1 recorded as delivered.');
    assert.deepEqual(ok.body.data, { id: 77, lotId: 5, lotNumber: 'L-1', productCode: 'FG-X', qtyPcs: 120, balanceBefore: 520, balanceAfter: 400 });
    assert.deepEqual(inserts()[0][2], [5, 120, 'Shipped 2023, not recorded', 4]);
    assert.deepEqual(events.map((e) => e[0]).filter((k) => k !== 'query'), ['begin', 'commit', 'release']);
});

test('koreksi: pesan khusus koreksi', async () => {
    // Sisa 520 dan belum ada penyesuaian tercatat: koreksi ditolak 400
    const res = makeRes();
    await createDeliveryAdjustment(makeReq({ ...GOOD, qty: -5 }), res);
    assert.equal(res.code, 400);
    assert.match(res.body.message, /cannot exceed the adjustments already recorded/);
    assert.equal(inserts().length, 0);
});

test('input tidak valid ditolak 400 sebelum koneksi atau lock apa pun', async () => {
    const cases = [
        makeReq({ ...GOOD, lotId: 'abc' }),
        makeReq({ ...GOOD, qty: 0 }),
        makeReq({ ...GOOD, qty: 'x' }),
        makeReq({ ...GOOD, note: '' }),
        makeReq({ ...GOOD, note: 'a'.repeat(51) }),
        makeReq({ lotId: 5, qty: 10 }),
        makeReq({ ...GOOD }, { user: undefined }),
        makeReq(undefined)
    ];
    for (const req of cases) {
        const res = makeRes();
        await createDeliveryAdjustment(req, res);
        assert.equal(res.code, 400, JSON.stringify(req.body));
        assert.equal(res.body.success, false);
    }
    assert.equal(getConnectionCalls, 0);
});

test('pelaku tidak ada di tabel employees -> 400, rollback, tidak ada penulisan, lock dilepas', async () => {
    actorExists = false;
    const res = makeRes();
    await createDeliveryAdjustment(makeReq(GOOD), res);
    assert.equal(res.code, 400);
    assert.match(res.body.message, /User not found/);
    assert.equal(inserts().length, 0);
    assert.ok(events.some((e) => e[0] === 'rollback'));
    assert.ok(events.some((e) => e[0] === 'query' && /RELEASE_LOCK/.test(e[1])));
});

test('lock sibuk -> 409 tanpa transaksi', async () => {
    lockAcquired = 0;
    const res = makeRes();
    await createDeliveryAdjustment(makeReq(GOOD), res);
    assert.equal(res.code, 409);
    assert.equal(res.body.message, 'Another change is being saved. Please try again in a moment.');
    assert.ok(!events.some((e) => e[0] === 'begin'));
    assert.ok(events.some((e) => e[0] === 'release'));
});

test('lot tidak ditemukan -> 404 dan rollback', async () => {
    lot = undefined;
    const res = makeRes();
    await createDeliveryAdjustment(makeReq(GOOD), res);
    assert.equal(res.code, 404);
    assert.ok(events.some((e) => e[0] === 'rollback'));
    assert.equal(inserts().length, 0);
});

test('melebihi Sisa lot -> 400 dengan batas, rollback', async () => {
    const res = makeRes();
    await createDeliveryAdjustment(makeReq({ ...GOOD, qty: 521 }), res);
    assert.equal(res.code, 400);
    assert.match(res.body.message, /520 remaining/);
    assert.ok(events.some((e) => e[0] === 'rollback'));
});

test('error sistem dari database menjadi 500 generik tanpa membocorkan SQL', async () => {
    insertError = new Error('SELECT secret FROM x');
    const res = makeRes();
    await createDeliveryAdjustment(makeReq(GOOD), res);
    assert.equal(res.code, 500);
    assert.equal(res.body.message, 'Failed to record the delivery adjustment. Please try again or contact the administrator.');
    assert.ok(!/secret/.test(JSON.stringify(res.body)));
    assert.ok(events.some((e) => e[0] === 'rollback'));
});
