'use strict';

// Halaman stok per sub inventory: layanan (pengelompokan, status, penyaringan), controller, rute, dan izin menu STOCK.
// Database ditiru; kebenaran SQL-nya diperiksa terpisah terhadap data nyata.
process.env.LEDGER_ENABLED = 'true';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const norm = (sql) => sql.replace(/\s+/g, ' ').trim();

let queries = [];
let state;
const fakeDb = {
    query: async (sql, params = []) => {
        const text = norm(sql);
        queries.push({ sql: text, params });
        if (/FROM wms_ledger l JOIN/.test(text)) {
            const productId = /AND l\.id_product = \?/.test(text) ? params[params.length - 1] : null;
            return [state.lines.filter((r) => productId === null || r.id_product === productId)];
        }
        if (/FROM products/.test(text)) return [state.products];
        if (/MAX\(trans_date\)/.test(text)) return [[{ data_until: state.dataUntil }]];
        return [[]];
    }
};

const originalLoad = Module._load;
Module._load = function patched(request) {
    if (request.endsWith('/config/db')) return { sipuroDb: fakeDb };
    if (request.endsWith('/auth/tokenHelper')) return { verifyToken: () => ({}) };
    return originalLoad.apply(this, arguments);
};
const stock = require('../../services/wms-ledger/ledgerStock');
const { listStock, listStockLots } = require('../../controllers/wms-ledger/ledgerStockController');
const router = require('../../routes/wmsLedgerRoutes');
const { MENUS } = require('../../services/access-permission/permissionCatalog');
const { DEFAULT_PERMISSIONS } = require('../../services/access-permission/permissionDefaults');

const line = (id_product, lot_num, current_sub, qty, exp_date = '2027-11-07') => ({ id_product, lot_num, current_sub, qty: String(qty), exp_date, status: 'GOOD' });
const makeRes = () => {
    const res = { code: 200, body: null };
    res.status = (c) => { res.code = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    return res;
};

test.beforeEach(() => {
    queries = [];
    process.env.LEDGER_ENABLED = 'true';
    state = {
        products: [
            { id_product: 1, product_code: 'FG-MC-00026', product_name: 'MINI CONE' },
            { id_product: 2, product_code: 'FG-AA-00002', product_name: 'ALPHA BAR' },
            { id_product: 3, product_code: 'FG-ZZ-00003', product_name: 'ZERO ITEM' }
        ],
        lines: [
            line(1, 'FM0-271107', 'RKT-WHS-01', 100),
            line(1, 'FM0-271107', 'RKT-STG-01', 20),
            line(1, 'FM0-271107', 'RKT-QRT-01', -5),
            line(1, 'FM0-280101', 'RKT-WHS-01', 40, '2028-01-01'),
            line(1, 'FM0-270101', 'RKT-WHS-01', 7, '2027-01-01'),
            line(1, 'FM0-271001', 'RKT-ODD-99', 3, ''),
            line(1, 'FM0-271001', null, 1, ''),
            line(2, 'FA0-270821', 'RKT-WHS-01', 50),
            line(3, 'FZ0-270101', 'RKT-WHS-01', 0),
            line(3, 'FZ0-270101', 'RKT-STG-01', 0)
        ],
        dataUntil: '2026-12-18 08:57:06'
    };
});

test('lot: stok per sub, total, dan status; penyesuaian Edit Quantity tidak ikut', async () => {
    const result = await stock.getLotStock(fakeDb, 1, { includeZero: true });
    const lot = result.lots.find((l) => l.lotNumber === 'FM0-271107');
    assert.equal(lot.bySub['RKT-WHS-01'], 100);
    assert.equal(lot.bySub['RKT-STG-01'], 20);
    assert.equal(lot.bySub['RKT-QRT-01'], -5);
    assert.equal(lot.total, 115);
    assert.equal(lot.status, 'GOOD');
    assert.ok(!('adjustment' in lot) && !('sipuroStock' in lot));
    assert.ok(!queries.some((q) => /FROM lots/.test(q.sql)));
});

test('kolom sub: sembilan sub dikenal selalu ada berurutan tetap, sub tak dikenal menyusul, tanpa sub bernama (none)', async () => {
    const { subs, lots } = await stock.getLotStock(fakeDb, 1, { includeZero: true });
    assert.deepEqual(subs.slice(0, stock.KNOWN_SUBS.length), [...stock.KNOWN_SUBS]);
    assert.deepEqual(subs.slice(stock.KNOWN_SUBS.length), ['(none)', 'RKT-ODD-99']);
    const odd = lots.find((l) => l.lotNumber === 'FM0-271001');
    assert.equal(odd.bySub['RKT-ODD-99'], 3);
    assert.equal(odd.bySub['(none)'], 1);
    assert.equal(odd.total, 4);
});

test('lot diurutkan menurut kedaluwarsa terdekat (FEFO), tanpa tanggal di akhir', async () => {
    const { lots } = await stock.getLotStock(fakeDb, 1, { includeZero: true });
    assert.deepEqual(lots.map((l) => l.lotNumber), ['FM0-270101', 'FM0-271107', 'FM0-280101', 'FM0-271001']);
});

test('item: jumlah semua lot per sub, total; urut kode produk', async () => {
    const result = await stock.getItemStock(fakeDb, { includeZero: true, offset: 0, limit: 10 });
    assert.deepEqual(result.items.map((i) => i.productCode), ['FG-AA-00002', 'FG-MC-00026', 'FG-ZZ-00003']);
    const item = result.items.find((i) => i.productId === 1);
    assert.equal(item.bySub['RKT-WHS-01'], 147);
    assert.equal(item.bySub['RKT-STG-01'], 20);
    assert.equal(item.total, 100 + 20 - 5 + 40 + 7 + 3 + 1);
    assert.equal(item.productName, 'MINI CONE');
    assert.equal(result.dataUntil, '2026-12-18 08:57:06');
});

test('stok nol disembunyikan bawaan (item dan lot), ditampilkan bila diminta', async () => {
    const hidden = await stock.getItemStock(fakeDb, { includeZero: false, offset: 0, limit: 10 });
    assert.deepEqual(hidden.items.map((i) => i.productCode), ['FG-AA-00002', 'FG-MC-00026']);
    assert.equal(hidden.totalItems, 2);
    const shown = await stock.getItemStock(fakeDb, { includeZero: true, offset: 0, limit: 10 });
    assert.equal(shown.totalItems, 3);

    state.lines.push(line(1, 'FM0-ZERO', 'RKT-WHS-01', 0));
    const lots = await stock.getLotStock(fakeDb, 1);
    assert.ok(!lots.lots.some((l) => l.lotNumber === 'FM0-ZERO'));
    assert.ok((await stock.getLotStock(fakeDb, 1, { includeZero: true })).lots.some((l) => l.lotNumber === 'FM0-ZERO'));
});

test('pencarian menurut kode atau nama (tanpa membedakan huruf besar kecil); halaman dan total', async () => {
    assert.deepEqual((await stock.getItemStock(fakeDb, { search: 'mini', offset: 0, limit: 10 })).items.map((i) => i.productCode), ['FG-MC-00026']);
    assert.deepEqual((await stock.getItemStock(fakeDb, { search: 'fg-aa', offset: 0, limit: 10 })).items.map((i) => i.productCode), ['FG-AA-00002']);
    const page2 = await stock.getItemStock(fakeDb, { includeZero: true, offset: 2, limit: 2 });
    assert.deepEqual(page2.items.map((i) => i.productCode), ['FG-ZZ-00003']);
    assert.equal(page2.totalItems, 3);
});

test('stok negatif ditampilkan apa adanya', async () => {
    state.lines = [line(1, 'FM0-NEG', 'RKT-WHS-01', -8)];
    const result = await stock.getItemStock(fakeDb, { offset: 0, limit: 10 });
    assert.equal(result.items[0].total, -8);
});

test('SQL: hanya lot GOOD berdasarkan baris terbaru lot; produk dibatasi di dalam dan di luar subquery', async () => {
    await stock.getLotStock(fakeDb, 1);
    const q = queries.find((x) => /FROM wms_ledger l JOIN/.test(x.sql));
    assert.match(q.sql, /ROW_NUMBER\(\) OVER \(PARTITION BY item_code, lot_num ORDER BY trans_date DESC, id DESC\)/);
    assert.match(q.sql, /WHERE latest\.status = \?/);
    assert.match(q.sql, /SUM\(l\.qty_in - l\.qty_out\)/);
    assert.deepEqual(q.params, [1, 'GOOD', 1]);
    queries = [];
    await stock.getItemStock(fakeDb, {});
    assert.deepEqual(queries.find((x) => /FROM wms_ledger l JOIN/.test(x.sql)).params, ['GOOD']);
});

test('SQL: allStatuses tidak menyaring status; produk tetap dibatasi', async () => {
    await stock.getLotStock(fakeDb, 1, { allStatuses: true });
    let q = queries.find((x) => /FROM wms_ledger l JOIN/.test(x.sql));
    assert.doesNotMatch(q.sql, /latest\.status = \?/);
    assert.match(q.sql, /WHERE l\.id_product = \?/);
    assert.deepEqual(q.params, [1, 1]);

    queries = [];
    await listStock({ query: { allStatuses: '1' } }, makeRes());
    q = queries.find((x) => /FROM wms_ledger l JOIN/.test(x.sql));
    assert.doesNotMatch(q.sql, /latest\.status = \?/);
    assert.deepEqual(q.params, []);
});

test('activeSubs: hanya sub yang tidak nol pada lot hasil filter, dihitung lintas halaman', async () => {
    const page = await stock.getItemStock(fakeDb, { offset: 0, limit: 1 });
    assert.deepEqual(page.activeSubs, ['RKT-WHS-01', 'RKT-STG-01', 'RKT-QRT-01', '(none)', 'RKT-ODD-99']);
    const filtered = await stock.getItemStock(fakeDb, { search: 'alpha', offset: 0, limit: 10 });
    assert.deepEqual(filtered.activeSubs, ['RKT-WHS-01']);

    // Saling meniadakan antar lot: total item nol, tetapi detail lot tetap butuh kolomnya
    state.lines.push(line(2, 'FA0-PLUS', 'RKT-PRO-01', 5), line(2, 'FA0-MIN', 'RKT-PRO-01', -5));
    const cancel = await stock.getItemStock(fakeDb, { search: 'alpha', offset: 0, limit: 10 });
    assert.deepEqual(cancel.activeSubs, ['RKT-PRO-01', 'RKT-WHS-01']);

    const res = makeRes();
    await listStock({ query: { search: 'alpha' } }, res);
    assert.deepEqual(res.body.meta.activeSubs, ['RKT-PRO-01', 'RKT-WHS-01']);
});

test('controller daftar: bentuk respons, halaman, batas, pencarian, includeZero', async () => {
    const res = makeRes();
    await listStock({ query: { page: '1', limit: '1', search: ' mini ', includeZero: '0' } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.success, true);
    assert.deepEqual(res.body.data.map((i) => i.productCode), ['FG-MC-00026']);
    assert.deepEqual(res.body.pagination, { currentPage: 1, limit: 1, totalItems: 1, totalPages: 1 });
    assert.equal(res.body.meta.subs.length, 13);
    assert.equal(res.body.meta.dataUntil, '2026-12-18 08:57:06');

    const all = makeRes();
    await listStock({ query: { limit: '1', includeZero: 'true' } }, all);
    assert.equal(all.body.pagination.totalItems, 3);
    assert.equal(all.body.pagination.totalPages, 3);

    const big = makeRes();
    await listStock({ query: { limit: '9999' } }, big);
    assert.equal(big.body.pagination.limit, 100);
});

test('controller lot: id produk wajib valid, produk tak dikenal 404, hasil memuat kode dan nama produk', async () => {
    let res = makeRes();
    await listStockLots({ params: { productId: 'abc' }, query: {} }, res);
    assert.equal(res.code, 400);

    res = makeRes();
    await listStockLots({ params: { productId: '999' }, query: {} }, res);
    assert.equal(res.code, 404);

    res = makeRes();
    await listStockLots({ params: { productId: '1' }, query: {} }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.meta.productCode, 'FG-MC-00026');
    assert.ok(res.body.data.length >= 3);
});

test('saklar LEDGER_ENABLED mati: 409 tanpa satu pun query ke database', async () => {
    process.env.LEDGER_ENABLED = 'false';
    for (const [handler, req] of [[listStock, { query: {} }], [listStockLots, { params: { productId: '1' }, query: {} }]]) {
        const res = makeRes();
        await handler(req, res);
        assert.equal(res.code, 409);
        assert.match(res.body.message, /LEDGER_ENABLED/);
    }
    assert.equal(queries.length, 0);
});

test('rute: dua GET di bawah izin menu STOCK/read', () => {
    const gets = router.stack.filter((l) => l.route && l.route.methods.get);
    assert.deepEqual(gets.map((l) => l.route.path).sort(), ['/stock', '/stock/:productId/lots']);
    gets.forEach((l) => assert.equal(l.route.stack.length, 2, l.route.path)); // [izin, controller]
});

test('izin: menu STOCK (read, export) terdaftar di katalog dan di seed awal hanya untuk PPIC', () => {
    assert.deepEqual(MENUS.STOCK.actions, ['read', 'export']);
    assert.equal(MENUS.STOCK.label, 'Stock');
    assert.deepEqual(DEFAULT_PERMISSIONS.STOCK.read, ['PPIC']);
    assert.deepEqual(DEFAULT_PERMISSIONS.STOCK.export, ['PPIC']);
});

test('server.js mendaftarkan /api/wms-ledger setelah requireAuth', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
    const authAt = source.indexOf("app.use('/api', requireAuth)");
    const ledgerAt = source.indexOf("app.use('/api/wms-ledger', wmsLedgerRoutes)");
    assert.ok(authAt > 0 && ledgerAt > authAt);
    assert.ok(source.includes("require('./routes/wmsLedgerRoutes')"));
});

test('urutan kolom sub inventory mengikuti urutan operasional', () => {
    assert.deepEqual(stock.KNOWN_SUBS.map((s) => s.split('-')[1]),
        ['PRO', 'WHS', 'VDR', 'STG', 'WHR', 'QRT', 'LAB', 'RWK', 'SCR', 'RND', 'PRD']);
});
