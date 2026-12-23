'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../../services/delivery-order/deliveryOrderAdjustments');

/**
 * Koneksi tiruan. Lot id 5: produksi bersih 1000, adjusted_qty 20, DO 600, retur 100, penyesuaian tercatat 0
 * => qty lot 1020, terkirim bersih 500, Sisa 520.
 */
const makeConn = (over = {}) => {
    const calls = [];
    const st = { lot: { lot_id: 5, lot_number: 'L-1', id_product: 2, adjusted_qty: 20, product_code: 'FG-X' },
        net: 1000, delivered: 600, returned: 100, adjusted: 0, ...over };
    return {
        calls,
        query: async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            calls.push({ sql: s, params });
            if (/FROM lots l JOIN products p/.test(s)) return [[st.lot]];
            if (/FROM production_lot_upload_details/.test(s)) return [[{ net_all: String(st.net) }]];
            if (/FROM delivery_order_lots/.test(s)) return [[{ total: String(st.delivered) }]];
            if (/FROM delivery_returns/.test(s)) return [[{ total: String(st.returned) }]];
            if (/FROM lot_delivery_adjustments/.test(s)) return [[{ total: String(st.adjusted) }]];
            if (/^INSERT INTO lot_delivery_adjustments/.test(s)) return [{ insertId: 77 }];
            return [[]];
        }
    };
};
const find = (c, re) => c.calls.filter((x) => re.test(x.sql));
const ARGS = { lotId: 5, qty: 100, note: 'Shipped 2023, not recorded', userId: 4 };

// ---------- parser input ----------

test('parseLotId', () => {
    assert.equal(svc.parseLotId('15'), 15);
    for (const bad of ['abc', '0', '-1', '1.5', '', undefined, null, '12abc']) {
        assert.throws(() => svc.parseLotId(bad), (e) => e.status === 400, String(bad));
    }
});

test('parseQty: bilangan bulat bukan nol; negatif (koreksi) diperbolehkan', () => {
    assert.equal(svc.parseQty(120), 120);
    assert.equal(svc.parseQty('120'), 120);
    assert.equal(svc.parseQty(' 7 '), 7);
    assert.equal(svc.parseQty(-30), -30);
    assert.equal(svc.parseQty('-30'), -30);
    assert.equal(svc.parseQty(2147483647), 2147483647);
    for (const bad of [0, '0', '-0', 1.5, '1.5', '', '  ', 'abc', true, null, undefined, NaN, Infinity, 2147483648, -2147483648, '1e3', [], {}]) {
        assert.throws(() => svc.parseQty(bad), (e) => e.status === 400, String(bad));
    }
});

test('parseNote: wajib, dipangkas, maksimum 50 karakter', () => {
    assert.equal(svc.parseNote('  Shipped 2023  '), 'Shipped 2023');
    assert.equal(svc.parseNote('a'.repeat(50)).length, 50);
    for (const bad of [undefined, null, '', '   ', 5, {}, [], 'a'.repeat(51)]) {
        assert.throws(() => svc.parseNote(bad), (e) => e.status === 400, String(bad));
    }
});

test('formatQty: pemisah ribuan gaya Indonesia', () => {
    assert.equal(svc.formatQty(1234567), '1.234.567');
});

// ---------- saldo lot ----------

test('saldo lot: Sisa = (produksi bersih + adjusted_qty) - (DO - retur + penyesuaian)', async () => {
    const balance = await svc.fetchLotAdjustmentBalance(makeConn({ adjusted: 120 }), 5);
    assert.deepEqual(balance, {
        lotId: 5, lotNumber: 'L-1', productCode: 'FG-X',
        qtyLot: 1020, deliveredPcs: 600, returnedPcs: 100, adjustedPcs: 120, balancePcs: 400
    });
});

test('saldo lot: kueri memakai pasangan (nomor lot, produk lot) dan collation yang sama dengan Ready to Ship', async () => {
    const c = makeConn();
    await svc.fetchLotAdjustmentBalance(c, 5);
    const production = find(c, /FROM production_lot_upload_details/)[0];
    assert.match(production.sql, /scope = 'LOT' AND is_active = 1/);
    assert.match(production.sql, /t\.trans_type COLLATE utf8mb4_unicode_ci = u\.trans_type COLLATE utf8mb4_unicode_ci/);
    assert.deepEqual(production.params, ['L-1', 'FG-X']);
    assert.deepEqual(find(c, /FROM delivery_order_lots/)[0].params, ['L-1', 2]);
    assert.deepEqual(find(c, /FROM delivery_returns/)[0].params, ['L-1', 2]);
    assert.deepEqual(find(c, /FROM lot_delivery_adjustments/)[0].params, [5]);
});

test('saldo lot: lot tidak ditemukan -> null dan tidak ada kueri lanjutan', async () => {
    const c = makeConn({ lot: undefined });
    assert.equal(await svc.fetchLotAdjustmentBalance(c, 9), null);
    assert.equal(c.calls.length, 1);
});

// ---------- catat penyesuaian ----------

test('catat: sukses; menyimpan lot, qty, catatan, pelaku; hasil memuat Sisa sebelum dan sesudah', async () => {
    const c = makeConn();
    const out = await svc.createLotAdjustment(c, ARGS);
    assert.deepEqual(out, { id: 77, lotId: 5, lotNumber: 'L-1', productCode: 'FG-X', qtyPcs: 100, balanceBefore: 520, balanceAfter: 420 });
    const insert = find(c, /^INSERT INTO lot_delivery_adjustments/);
    assert.equal(insert.length, 1);
    assert.deepEqual(insert[0].params, [5, 100, 'Shipped 2023, not recorded', 4]);
});

test('catat: sama dengan Sisa lot diperbolehkan (Sisa menjadi 0); satu pcs lebih ditolak 400 dengan batas', async () => {
    const ok = await svc.createLotAdjustment(makeConn(), { ...ARGS, qty: 520 });
    assert.equal(ok.balanceAfter, 0);

    const c = makeConn();
    await assert.rejects(
        svc.createLotAdjustment(c, { ...ARGS, qty: 521 }),
        (e) => e.status === 400 && /exceeds the remaining quantity/.test(e.message) && /520 remaining/.test(e.message)
    );
    assert.equal(find(c, /^INSERT/).length, 0);
});

test('catat: lot tanpa Sisa menolak qty positif; Sisa negatif dilaporkan 0', async () => {
    const c = makeConn({ delivered: 1020, returned: 0 }); // Sisa 0
    await assert.rejects(svc.createLotAdjustment(c, ARGS), (e) => e.status === 400 && /0 remaining/.test(e.message));
    const over = makeConn({ delivered: 1500, returned: 0 }); // Sisa -480
    await assert.rejects(svc.createLotAdjustment(over, ARGS), (e) => e.status === 400 && /0 remaining/.test(e.message));
    assert.equal(find(c, /^INSERT/).length + find(over, /^INSERT/).length, 0);
});

test('koreksi: boleh sampai total penyesuaian yang tercatat; melebihi ditolak 400', async () => {
    const ok = await svc.createLotAdjustment(makeConn({ adjusted: 120 }), { ...ARGS, qty: -120 });
    assert.equal(ok.qtyPcs, -120);
    assert.equal(ok.balanceAfter, ok.balanceBefore + 120);

    const c = makeConn({ adjusted: 120 });
    await assert.rejects(
        svc.createLotAdjustment(c, { ...ARGS, qty: -121 }),
        (e) => e.status === 400 && /cannot exceed the adjustments already recorded/.test(e.message) && /120 recorded/.test(e.message)
    );
    assert.equal(find(c, /^INSERT/).length, 0);

    const none = makeConn({ adjusted: 0 });
    await assert.rejects(svc.createLotAdjustment(none, { ...ARGS, qty: -1 }), (e) => e.status === 400 && /0 recorded/.test(e.message));
});

test('koreksi tidak dibatasi Sisa lot (Sisa boleh bertambah)', async () => {
    const out = await svc.createLotAdjustment(makeConn({ adjusted: 500, delivered: 1020, returned: 0 }), { ...ARGS, qty: -200 });
    assert.equal(out.balanceAfter, out.balanceBefore + 200);
});

test('lot tidak ditemukan -> 404 tanpa menulis', async () => {
    const c = makeConn({ lot: undefined });
    await assert.rejects(svc.createLotAdjustment(c, ARGS), (e) => e.status === 404 && /Lot not found/.test(e.message));
    assert.equal(find(c, /^INSERT/).length, 0);
});

test('hanya membaca dan menambah baris: tidak ada UPDATE atau DELETE pada tabel mana pun', async () => {
    const c = makeConn();
    await svc.createLotAdjustment(c, ARGS);
    assert.equal(c.calls.filter((x) => /^(UPDATE|DELETE)/i.test(x.sql)).length, 0);
});
