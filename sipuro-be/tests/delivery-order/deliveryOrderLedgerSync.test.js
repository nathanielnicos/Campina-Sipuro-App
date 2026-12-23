'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSyncRows } = require('../../services/delivery-order/deliveryOrderLedgerSync');

const group = (over = {}) => ({
    direction: 'ISSUE', shipment_num: '390', item_code: 'FG-A', lot_num: 'FA1',
    qty_in: 0, qty_out: 100, trans_datetime: '2023-07-18 16:56:29', ...over
});
const total = (qty) => ({ reference_num: '390', product_code: 'FG-A', lot_number: 'FA1', qty });

describe('buildSyncRows', () => {
    test('menambahkan pengiriman yang belum tercatat', () => {
        const { rows } = buildSyncRows([group()], [], []);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].qty, 100);
    });

    test('hanya menambahkan selisih lebih', () => {
        assert.equal(buildSyncRows([group()], [total('60')], []).rows[0].qty, 40);
    });

    test('tidak menyentuh data yang sama atau lebih besar (hasil konversi)', () => {
        assert.equal(buildSyncRows([group()], [total(100)], []).rows.length, 0);
        assert.equal(buildSyncRows([group()], [total(800)], []).rows.length, 0);
    });

    test('retur dibandingkan dengan data retur, bukan DO', () => {
        const back = group({ direction: 'RETURN', qty_in: 10, qty_out: 0 });
        assert.equal(buildSyncRows([back], [total(100)], []).rows[0].qty, 10);
        assert.equal(buildSyncRows([back], [], [total(10)]).rows.length, 0);
    });

    test('melewati qty pecahan', () => {
        const result = buildSyncRows([group({ qty_out: 1.5 })], [], []);
        assert.equal(result.rows.length, 0);
        assert.equal(result.notWholeCount, 1);
    });
});
