'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');

// Muatan tiruan: loader dan persist diganti, sehingga yang diuji adalah alur service
let loaded = null;
const persistCalls = [];
const reopenCalls = [];
const order = [];
const originalLoad = Module._load;
Module._load = function patched(request) {
    if (request === './lotRebalanceLoader') return { loadRebalanceInput: async (...a) => { loaded = a; return currentInput(); } };
    if (request === './lotAllocationPersist') return { persistAllocationItems: async (conn, args) => { order.push('persist'); persistCalls.push(args); return { allocationCount: args.items.size }; } };
    if (request === './lotPoReopen') return { reopenClosedPoItems: async (conn, args) => { order.push('reopen'); reopenCalls.push(args); return { reopenedCount: args.poDetailIds.length, allocationCount: 0 }; } };
    return originalLoad.apply(this, arguments);
};
const { lotBatchKey } = require('../../services/production-lot/lotAllocationRules');
const svc = require('../../services/production-lot/lotRebalanceService');
const { BusinessError } = require('../../utils/businessError');

const po = (id, created, over = {}) => ({
    po_detail_id: id, po_header_id: id, id_product: 1, base_qty: 100, fulfilled_qty: 0, detail_status: 'Active',
    po_number: `PO${id}`, created_at: created, header_status: 'Approved', product_code: 'P1', product_name: 'P1', ...over
});
const alloc = (id, p, lot, batch, qty, status = 'Open') => ({ id, po_detail_id: p, lot_id: lot, id_batch: batch, allocated_qty: qty, status });
let allocs;
let patch = null;
const currentInput = () => { const input = baseInput(); if (patch) patch(input); return input; };
const baseInput = () => ({
    productId: 1,
    allocations: allocs,
    lots: [{ id: 1, lot_number: 'A', id_product: 1, actual_completed_datetime: '2026-02-01 10:00:00' }, { id: 2, lot_number: 'B', id_product: 1, actual_completed_datetime: '2026-02-02 10:00:00' }],
    batches: [{ id: 11, batch_number: 'B1', id_product: 1 }, { id: 12, batch_number: 'B2', id_product: 1 }],
    openPoDetails: [po(1, '2026-01-01 08:00:00', { fulfilled_qty: 60 }), po(2, '2026-01-02 08:00:00', { fulfilled_qty: 100 })],
    allProducts: [{ id_product: 1, product_code: 'P1', product_name: 'P1' }], productMappings: [], manualDeltas: new Map(),
    netByLotBatch: new Map([[lotBatchKey(1, 11), 60], [lotBatchKey(2, 12), 100]]), netByLot: new Map([[1, 60], [2, 100]]),
    firstCompleted: new Map([[lotBatchKey(1, 11), '2026-02-01 10:00:00'], [lotBatchKey(2, 12), '2026-02-02 10:00:00']]),
    lotDelivered: new Map()
});
const reset = () => { allocs = [alloc(1, 1, 1, 11, 60), alloc(2, 2, 2, 12, 100, 'Closed')]; persistCalls.length = 0; reopenCalls.length = 0; order.length = 0; loaded = null; patch = null; };

test('parseProductId, parseFingerprint', () => {
    assert.equal(svc.parseProductId('5'), 5);
    assert.throws(() => svc.parseProductId('x'), BusinessError);
    assert.throws(() => svc.parseFingerprint('abc'), (e) => e instanceof BusinessError && e.status === 400);
    assert.equal(svc.parseFingerprint('a'.repeat(64)), 'a'.repeat(64));
});

test('pratinjau: hasil + sidik jari, tidak menyimpan', async () => {
    reset();
    const r = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01' });
    assert.equal(r.canApply, true);
    assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(persistCalls.length, 0);
    assert.equal(loaded[2], undefined); // tanpa forUpdate
});

test('commit: sidik jari cocok -> persist dengan langkah riwayat dan status', async () => {
    reset();
    const { fingerprint } = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01' });
    const r = await svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', fingerprint, reason: 'fix hole', userId: 7 });
    assert.deepEqual(loaded[2], { forUpdate: true });
    assert.equal(persistCalls.length, 1);
    const call = persistCalls[0];
    assert.equal(call.userId, 7);
    assert.equal(call.reason, 'fix hole');
    const items = [...call.items.values()];
    assert.deepEqual(items.map((i) => [i.poDetailId, i.lotId, i.addedQty, i.rowStatus, i.transTypes]),
        [[1, 2, 40, 'Closed', ['Allocation Shift']], [2, 2, -40, 'Open', ['Allocation Shift']]]);
    assert.equal(r.changedAllocationCount, 2);
    assert.equal(r.poItemStatusChangeCount, 2);
});

test('commit: sidik jari berbeda -> 409 dan tidak menyimpan', async () => {
    reset();
    const { fingerprint } = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01' });
    // data berubah setelah pratinjau: lot B kini hanya 90
    allocs = [alloc(1, 1, 1, 11, 60), alloc(2, 2, 2, 12, 90)];
    patch = (input) => { input.openPoDetails[1].fulfilled_qty = 90; input.netByLotBatch.set(lotBatchKey(2, 12), 90); input.netByLot.set(2, 90); };
    await assert.rejects(() => svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', fingerprint, reason: 'x', userId: 1 }), (e) => e instanceof BusinessError && e.status === 409);
    assert.equal(persistCalls.length, 0);
});

test('commit: ada penghalang -> 422 dengan daftar alasan', async () => {
    reset();
    // edit manual -20 pada lot B: pembatalannya memulihkan 120, melebihi produksi bersih 80
    patch = (input) => { input.manualDeltas = new Map([[2, -20]]); input.netByLotBatch.set(lotBatchKey(2, 12), 80); input.netByLot.set(2, 80); };
    allocs = [alloc(1, 1, 1, 11, 60), alloc(2, 2, 2, 12, 100, 'Closed')];
    await assert.rejects(
        () => svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', fingerprint: 'a'.repeat(64), reason: 'x', userId: 1 }),
        (e) => e instanceof BusinessError && e.status === 422 && e.details && e.details.problems.length > 0
    );
    assert.equal(persistCalls.length, 0);
});

test('commit: tidak ada yang perlu digeser -> 400', async () => {
    reset();
    // PO1 sudah penuh oleh lot A, PO2 oleh lot B
    allocs = [alloc(1, 1, 1, 11, 100, 'Closed'), alloc(2, 2, 2, 12, 100, 'Closed')];
    patch = (input) => { input.openPoDetails[0].fulfilled_qty = 100; input.netByLotBatch.set(lotBatchKey(1, 11), 100); input.netByLot.set(1, 100); };
    const p = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01' });
    assert.equal(p.noChange, true);
    await assert.rejects(() => svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', fingerprint: p.fingerprint, reason: 'x', userId: 1 }), (e) => e.status === 400);
    assert.equal(persistCalls.length, 0);
});

test('daftar produk: hanya produk yang punya lot, dibatasi 500', async () => {
    let seen = null;
    const rows = await svc.listRebalanceProducts({ query: async (sql, params) => { seen = [sql.replace(/\s+/g, ' '), params]; return [[{ id_product: 1 }]]; } });
    assert.deepEqual(rows, [{ id_product: 1 }]);
    assert.match(seen[0], /EXISTS \(SELECT 1 FROM lots l WHERE l\.id_product = p\.id_product\)/);
    assert.deepEqual(seen[1], [500]);
});

test('parseStartDate: wajib, format YYYY-MM-DD, tanggal harus nyata', () => {
    assert.equal(svc.parseStartDate('2025-08-01'), '2025-08-01');
    assert.equal(svc.parseStartDate(' 2025-08-01 '), '2025-08-01');
    for (const bad of [undefined, null, '', '2025-8-1', '01-08-2025', '2025-02-30', '2025-13-01', 20250801]) {
        assert.throws(() => svc.parseStartDate(bad), (e) => e instanceof BusinessError && e.status === 400, String(bad));
    }
});

test('pratinjau: lot sebelum tanggal mulai tidak ikut (cakupan dilaporkan)', async () => {
    reset();
    const r = await svc.previewRebalance({}, { productId: 1, startDate: '2026-02-02' });
    assert.deepEqual(r.scope, { startDate: '2026-02-02', lotCount: 1, skippedLotCount: 1 });
    assert.ok(!r.changes.some((c) => c.lotNumber === 'A'));
});

test('parseExcludedPoIds: opsional, bilangan bulat positif, duplikat digabung', () => {
    assert.deepEqual(svc.parseExcludedPoIds(undefined), []);
    assert.deepEqual(svc.parseExcludedPoIds(null), []);
    assert.deepEqual(svc.parseExcludedPoIds([5, '3', 5]), [3, 5]);
    for (const bad of ['x', 7, [0], [1.5], ['a'], [-2], [{}], Array.from({ length: 201 }, (_, i) => i + 1)]) {
        assert.throws(() => svc.parseExcludedPoIds(bad), (e) => e instanceof BusinessError && e.status === 400);
    }
});

test('parseReopenPoIds: opsional, bilangan bulat positif, duplikat digabung', () => {
    assert.deepEqual(svc.parseReopenPoIds(undefined), []);
    assert.deepEqual(svc.parseReopenPoIds([5, '3', 5]), [3, 5]);
    for (const bad of ['x', 7, [0], [1.5], ['a'], [-2], Array.from({ length: 201 }, (_, i) => i + 1)]) {
        assert.throws(() => svc.parseReopenPoIds(bad), (e) => e instanceof BusinessError && e.status === 400 && /Reopened PO items/.test(e.message));
    }
});

test('pratinjau dan commit: PO dibuka kembali dihitung, dibuka lebih dulu, lalu alokasi disimpan', async () => {
    reset();
    patch = (input) => {
        input.openPoDetails = [po(2, '2026-01-02 08:00:00', { fulfilled_qty: 100 })];
        input.closedPoDetails = [po(1, '2026-01-01 08:00:00', { fulfilled_qty: 60, detail_status: 'Partially Closed' })];
    };
    allocs = [alloc(1, 1, 1, 11, 60, 'Force Closed'), alloc(2, 2, 2, 12, 100, 'Closed')];
    const p = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01', reopenPoIds: [1] });
    assert.equal(p.canApply, true);
    assert.deepEqual(p.reopenPoIds, [1]);
    assert.equal(p.poSummary.find((s) => s.poDetailId === 1).reopened, true);

    assert.equal(reopenCalls.length, 0); // pratinjau tidak menyimpan apa pun

    const r = await svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', reopenPoIds: [1], fingerprint: p.fingerprint, reason: 'fix gap', userId: 7 });
    assert.deepEqual(reopenCalls, [{ poDetailIds: [1], userId: 7 }]);
    assert.deepEqual(order, ['reopen', 'persist']);
    assert.equal(persistCalls.length, 1);
    assert.equal(r.reopenedPoItemCount, 1);
    const items = [...persistCalls[0].items.values()];
    assert.deepEqual(items.map((i) => [i.poDetailId, i.lotId, i.addedQty, i.rowStatus]), [[1, 2, 40, 'Closed'], [2, 2, -40, 'Open']]);
});

test('commit tanpa PO dibuka kembali: langkah membuka PO tidak dipanggil', async () => {
    reset();
    const { fingerprint } = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01' });
    const r = await svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', fingerprint, reason: 'x', userId: 7 });
    assert.equal(reopenCalls.length, 0);
    assert.equal(r.reopenedPoItemCount, 0);
});

test('commit: sidik jari pratinjau tanpa PO dibuka tidak cocok dengan commit yang membukanya -> 409 tanpa membuka apa pun', async () => {
    reset();
    patch = (input) => {
        input.openPoDetails = [po(2, '2026-01-02 08:00:00', { fulfilled_qty: 100 })];
        input.closedPoDetails = [po(1, '2026-01-01 08:00:00', { fulfilled_qty: 60, detail_status: 'Partially Closed' })];
    };
    allocs = [alloc(1, 1, 1, 11, 60, 'Force Closed'), alloc(2, 2, 2, 12, 100, 'Closed')];
    const { fingerprint } = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01' });
    await assert.rejects(
        () => svc.commitRebalance({}, { productId: 1, startDate: '2026-01-01', reopenPoIds: [1], fingerprint, reason: 'x', userId: 7 }),
        (e) => e instanceof BusinessError && e.status === 409
    );
    assert.equal(reopenCalls.length, 0);
    assert.equal(persistCalls.length, 0);
});

test('pratinjau: PO diabaikan yang bukan item PO aktif produk -> penghalang', async () => {
    reset();
    const r = await svc.previewRebalance({}, { productId: 1, startDate: '2026-01-01', excludedPoIds: [99] });
    assert.equal(r.canApply, false);
    assert.ok(r.blockers.some((b) => /cannot be excluded/.test(b)));
});
