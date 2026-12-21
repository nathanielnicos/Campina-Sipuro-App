'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const headerLogs = [];
const detailLogs = [];
const allocLogs = [];
const batchRefresh = [];
const originalLoad = Module._load;
Module._load = function patched(request) {
    if (request === '../purchase-order/poLogHelper') {
        return {
            logPOHeader: async (c, args) => { headerLogs.push(args); return 100 + headerLogs.length; },
            logPODetails: async (c, id, rows) => { detailLogs.push([id, rows]); }
        };
    }
    if (request === './lotAllocationLog') return { logAllocationUpdate: async (c, rows, by) => { allocLogs.push([rows, by]); } };
    if (request === './lotStatusService') return { refreshBatchStatuses: async (c, ids) => { batchRefresh.push(ids); } };
    return originalLoad.apply(this, arguments);
};
const { reopenClosedPoItems, REOPEN_REASON, REOPEN_LOG_ACTION } = require('../../services/production-lot/lotPoReopen');
const { BusinessError } = require('../../utils/businessError');

const detail = (id, header, status = 'Partially Closed') => ({ po_detail_id: id, po_header_id: header, id_product: 5, qty: 100, base_qty: 100, total_price: '10.00', status });
const make = ({ details, allocations = [], affected }) => {
    const sqls = [];
    return {
        sqls,
        query: async (sql, params) => {
            const t = sql.replace(/\s+/g, ' ').trim();
            sqls.push([t, params]);
            if (/^SELECT .* FROM po_details/.test(t)) return [details];
            if (/^UPDATE po_details/.test(t)) return [{ affectedRows: affected === undefined ? details.length : affected }];
            if (/^SELECT .* FROM po_lot_allocations/.test(t)) return [allocations];
            return [{ affectedRows: 1 }];
        }
    };
};
const reset = () => { headerLogs.length = 0; detailLogs.length = 0; allocLogs.length = 0; batchRefresh.length = 0; };

test('alasan maksimum 50 karakter dan memakai jenis riwayat PO yang sudah ada', () => {
    assert.ok(REOPEN_REASON.length <= 50);
    assert.equal(REOPEN_LOG_ACTION, 'REJECT_CLOSE_ITEM');
});

test('membuka item: item Active dan alasan close dibersihkan, alokasi Force Closed menjadi Open dengan riwayat', async () => {
    reset();
    const c = make({
        details: [detail(1, 10), detail(2, 10, 'Closed'), detail(3, 11)],
        allocations: [
            { id: 7, po_detail_id: 1, lot_id: 1, id_batch: 11, allocated_qty: '60', status: 'Force Closed' },
            { id: 8, po_detail_id: 3, lot_id: 2, id_batch: 12, allocated_qty: 0, status: 'Force Closed' }
        ]
    });
    const r = await reopenClosedPoItems(c, { poDetailIds: [3, 1, 2, 1], userId: 7 });
    assert.deepEqual(r, { reopenedCount: 3, allocationCount: 2 });

    const upd = c.sqls.find(([s]) => /^UPDATE po_details/.test(s));
    assert.match(upd[0], /SET status = \?, close_reason = NULL/);
    assert.deepEqual(upd[1], ['Active', [1, 2, 3], ['Closed', 'Partially Closed']]);

    const allocUpd = c.sqls.find(([s]) => /^UPDATE po_lot_allocations/.test(s));
    assert.deepEqual(allocUpd[1], ['Open', 7, [7, 8], 'Force Closed']);
    assert.deepEqual(allocLogs[0][0].map((l) => [l.allocation_id, l.old_status, l.new_status, l.old_allocated_qty, l.new_allocated_qty, l.reason]),
        [[7, 'Force Closed', 'Open', 60, 60, REOPEN_REASON], [8, 'Force Closed', 'Open', 0, 0, REOPEN_REASON]]);
    assert.equal(allocLogs[0][1], 7);
    assert.deepEqual(batchRefresh[0].sort(), [11, 12]);

    // satu riwayat per header, memuat item-item header itu
    assert.deepEqual(headerLogs.map((h) => [h.poHeaderId, h.actionType, h.actionBy, h.reason]), [[10, REOPEN_LOG_ACTION, 7, REOPEN_REASON], [11, REOPEN_LOG_ACTION, 7, REOPEN_REASON]]);
    assert.deepEqual(detailLogs.map(([id, rows]) => [id, rows.map((x) => [x.po_detail_id, x.old_status, x.new_status])]),
        [[101, [[1, 'Partially Closed', 'Active'], [2, 'Closed', 'Active']]], [102, [[3, 'Partially Closed', 'Active']]]]);
});

test('tidak ada alokasi Force Closed: tidak ada UPDATE atau riwayat alokasi', async () => {
    reset();
    const c = make({ details: [detail(1, 10)] });
    const r = await reopenClosedPoItems(c, { poDetailIds: [1], userId: 7 });
    assert.deepEqual(r, { reopenedCount: 1, allocationCount: 0 });
    assert.ok(!c.sqls.some(([s]) => /^UPDATE po_lot_allocations/.test(s)));
    assert.equal(allocLogs.length, 0);
});

test('daftar kosong: tidak melakukan apa pun', async () => {
    reset();
    const c = make({ details: [] });
    assert.deepEqual(await reopenClosedPoItems(c, { poDetailIds: [], userId: 7 }), { reopenedCount: 0, allocationCount: 0 });
    assert.equal(c.sqls.length, 0);
});

test('item sudah berubah (bukan Closed/Partially Closed, hilang, atau UPDATE tidak kena semua) -> 409', async () => {
    for (const cfg of [
        { details: [detail(1, 10, 'Active')] },
        { details: [] },
        { details: [detail(1, 10)], affected: 0 }
    ]) {
        reset();
        await assert.rejects(
            () => reopenClosedPoItems(make(cfg), { poDetailIds: [1], userId: 7 }),
            (e) => e instanceof BusinessError && e.status === 409
        );
        assert.equal(headerLogs.length, 0);
    }
});
