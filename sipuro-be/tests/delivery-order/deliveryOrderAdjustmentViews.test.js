'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchDeliveryOrderPage, shapeByLot } = require('../../services/delivery-order/deliveryOrderQuery');
const { READY_BASE_SQL } = require('../../services/delivery-order/deliveryOrderReadyToShip');

// Catatan "pengiriman tidak tercatat" (lot_delivery_adjustments) di Ready to Ship dan ledger Lot Number

const ledger = (type, id, number, at, pcs, ctn, extra = {}) => ({
    entry_type: type, lot_number: 'L1', id_product: 1, product_code: 'A', product_name: 'Prod A', pcs_per_ctn: 50,
    ref_id: id, ref_number: number, entry_datetime: at, qty_pcs: String(pcs), qty_ctn: String(ctn), ...extra
});
const adjustment = (id, note, at, pcs, who = 'Budi') => ({
    entry_type: 'ADJUSTMENT', lot_number: 'L1', id_product: 1, product_code: 'A', product_name: 'Prod A', pcs_per_ctn: 50,
    ref_id: id, ref_number: note, entry_datetime: at, qty_pcs: String(pcs), recorded_by: who
});
const lotInfo = (qty) => ({
    lot_number: 'L1', id_product: 1, product_code: 'A', product_name: 'Prod A', pcs_per_ctn: 50,
    actual_completed_datetime: '2025-11-01 08:00:00', expired_date: '2027-11-01', qty_lot: String(qty), allocated_qty: '1000'
});

test('Ready to Ship: terkirim bersih = DO + penyesuaian (lewat lots.id); sisa > 0 dan syarat lain tidak berubah', () => {
    const sql = READY_BASE_SQL.replace(/\s+/g, ' ');
    assert.match(sql, /FROM delivery_order_lots UNION ALL SELECT lx\.lot_number COLLATE utf8mb4_unicode_ci AS lot_number, lx\.id_product AS product_id, ad\.qty_pcs FROM lot_delivery_adjustments ad JOIN lots lx ON lx\.id = ad\.lot_id \) sent GROUP BY lot_number, product_id/);
    // rumus sisa tetap sama: qty lot - (kirim - retur)
    assert.match(sql, /AS balance_pcs/);
    assert.match(sql, /WHERE COALESCE\(pr\.net_all, 0\) \+ l\.adjusted_qty - \(COALESCE\(dd\.kirim, 0\) - COALESCE\(rt\.retur, 0\)\) - COALESCE\(mc\.keluar, 0\) > 0$/);
    assert.doesNotMatch(READY_BASE_SQL, /\?/);
});

test('ledger lot: penyesuaian mengurangi saldo seperti DO, dengan catatan dan nama pencatat', () => {
    const rows = shapeByLot(
        [
            ledger('DO', 11, 'DO1', '2025-12-01 08:00:00', 300, 6),
            adjustment(5, 'Old shipment', '2025-12-02 08:00:00', 200)
        ],
        [lotInfo(1000)], ['L1']
    );
    assert.deepEqual(rows.map((r) => r.entry_type), ['LOT', 'DO', 'ADJUSTMENT']);
    assert.deepEqual(rows.map((r) => r.balance_pcs), [1000, 700, 500]);
    assert.deepEqual(rows.map((r) => r.signed_qty_pcs), [1000, -300, -200]);
    assert.ok(rows.every((r) => r.lot_balance_pcs === 500));

    const adj = rows[2];
    assert.equal(adj.entry_id, 5);
    assert.equal(adj.entry_number, 'Old shipment');
    assert.equal(adj.note, 'Old shipment');
    assert.equal(adj.recorded_by, 'Budi');
    assert.equal(adj.qty_pcs, 200);
    assert.equal(adj.qty_ctn, 4);
    assert.equal(adj.signed_qty_ctn, -4);
    assert.equal(adj.balance_ctn, 10);
    assert.equal(adj.delivery_order_id, null);
    assert.equal(adj.do_number, null);
    // baris DO tidak membawa field penyesuaian
    assert.ok(!('note' in rows[1]) && !('recorded_by' in rows[1]));
});

test('ledger lot: koreksi (qty negatif) menambah saldo kembali; pencatat kosong menjadi null', () => {
    const rows = shapeByLot(
        [
            adjustment(5, 'Old shipment', '2025-12-02 08:00:00', 200),
            adjustment(6, 'Wrong qty', '2025-12-03 08:00:00', -50, null)
        ],
        [lotInfo(1000)], ['L1']
    );
    assert.deepEqual(rows.map((r) => r.balance_pcs), [1000, 800, 850]);
    assert.equal(rows[2].signed_qty_pcs, 50);
    assert.equal(rows[2].recorded_by, null);
    assert.equal(rows[2].lot_balance_pcs, 850);
});

test('ledger lot: waktu sama -> DO, retur, lalu penyesuaian', () => {
    const at = '2025-12-01 08:00:00';
    const rows = shapeByLot(
        [adjustment(1, 'N', at, 10), ledger('RETURN', 2, 'RT1', at, 5, 0.1), ledger('DO', 3, 'DO1', at, 20, 0.4)],
        [lotInfo(100)], ['L1']
    );
    assert.deepEqual(rows.map((r) => r.entry_type), ['LOT', 'DO', 'RETURN', 'ADJUSTMENT']);
    assert.deepEqual(rows.map((r) => r.balance_pcs), [100, 80, 85, 75]);
});

test('ledger lot: Miscellaneous dan stok retur / scrap mengurangi saldo; HELD selalu paling bawah', () => {
    const wms = (type, id, number, at, pcs) => ({
        entry_type: type, lot_number: 'L1', id_product: 1, product_code: 'A', product_name: 'Prod A', pcs_per_ctn: 50,
        ref_id: id, ref_number: number, entry_datetime: at, qty_pcs: String(pcs)
    });
    const rows = shapeByLot(
        [
            wms('HELD', 9, 'RKT-WHR-01', null, 50),
            ledger('DO', 11, 'DO1', '2025-12-01 08:00:00', 800, 16),
            wms('MISC', 3, 'Miscellaneous issue', '2025-12-02 08:00:00', 150),
            wms('MISC', 4, 'Miscellaneous receipt', '2025-12-03 08:00:00', -50)
        ],
        [lotInfo(1000)], ['L1']
    );
    assert.deepEqual(rows.map((r) => r.entry_type), ['LOT', 'DO', 'MISC', 'MISC', 'HELD']);
    assert.deepEqual(rows.map((r) => r.balance_pcs), [1000, 200, 50, 100, 50]);
    assert.deepEqual(rows.map((r) => r.signed_qty_pcs), [1000, -800, -150, 50, -50]);
    assert.equal(rows[4].signed_qty_ctn, -1);
    assert.ok(rows.every((r) => r.lot_balance_pcs === 50));
});

const fakeDb = (answers) => {
    const log = [];
    return { log, query: async (sql, params) => { log.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return [answers.shift()]; } };
};
const request = { displayMode: 'BY_LOT', whereSql: '1 = 1', params: [], limit: 10, offset: 0, order: 'DESC' };

test('tampilan lot: query penyesuaian per nomor lot (tanpa filter) dan hasilnya masuk ke ledger', async () => {
    const db = fakeDb([
        [{ total: 1 }], [{ key_id: 'L1' }],
        [ledger('DO', 11, 'DO1', '2025-12-01 08:00:00', 300, 6)],
        [lotInfo(1000)],
        [adjustment(5, 'Old shipment', '2025-12-02 08:00:00', 200)]
    ]);
    const { data } = await fetchDeliveryOrderPage(db, request);

    assert.equal(db.log.length, 6);
    assert.match(db.log[5].sql, /FROM wms_ledger w JOIN products p/);
    assert.deepEqual(db.log[5].params, [['L1'], ['L1']]);
    assert.match(db.log[4].sql, /FROM lot_delivery_adjustments a JOIN lots l ON l\.id = a\.lot_id/);
    assert.match(db.log[4].sql, /LEFT JOIN employees e ON e\.id = a\.created_by/);
    assert.match(db.log[4].sql, /WHERE l\.lot_number IN \(\?\)$/);
    assert.deepEqual(db.log[4].params, [['L1']]);
    assert.deepEqual(data.map((r) => `${r.entry_type}:${r.balance_pcs}`), ['LOT:1000', 'DO:700', 'ADJUSTMENT:500']);
});

test('tabel penyesuaian kosong: hasil ledger sama persis dengan sebelum fitur ini', async () => {
    const answersFor = (adjustments) => [
        [{ total: 1 }], [{ key_id: 'L1' }],
        [ledger('DO', 11, 'DO1', '2025-12-01 08:00:00', 300, 6), ledger('RETURN', 7, 'RT1', '2025-12-03 09:00:00', 44, 0.88)],
        [lotInfo(1000)], adjustments
    ];
    const withEmpty = await fetchDeliveryOrderPage(fakeDb(answersFor([])), request);
    const withNone = await fetchDeliveryOrderPage(fakeDb(answersFor(undefined)), request);
    assert.deepEqual(withEmpty, withNone);
    assert.deepEqual(withEmpty.data.map((r) => r.balance_pcs), [1000, 700, 744]);
    assert.ok(withEmpty.data.every((r) => r.entry_type !== 'ADJUSTMENT'));
});
