'use strict';

/**
 * Stok per sub inventory dari ledger WMS06 (hanya membaca).
 *
 * Aturan (disepakati):
 *  - Stok sebuah pasangan item-lot = jumlah (Qty In - Qty Out) per Current Sub.
 *  - Bawaan hanya lot berstatus GOOD; dengan allStatuses semua status dihitung. Status lot = status baris TERBARU
 *    lot itu (Trans Date, lalu id), karena Status di laporan WMS adalah status lot saat file ditarik.
 *  - Total Stock = jumlah semua sub. Penyesuaian Edit Quantity (lots.adjusted_qty) tidak ikut.
 *  - Satuan Pcs (PAC di WMS = Pcs di SIPURO).
 *
 * Seluruh agregasi per (lot, sub) dilakukan satu query; pengelompokan per item dan per lot dikerjakan di sini
 * (jumlah produk terdaftar kecil), sehingga total, penyaringan, dan halaman selalu konsisten.
 */

const GOOD_STATUS = 'GOOD';

// Urutan kolom = urutan operasional (alur utama, retur, QC, lainnya). Kolom sub inventory yang tetap tampil walau stoknya nol; sub lain yang ditemukan di data ditambahkan di belakangnya.
const KNOWN_SUBS = Object.freeze([
    'RKT-PRO-01', 'RKT-WHS-01', 'RKT-VDR-01', 'RKT-STG-01', 'RKT-WHR-01',
    'RKT-QRT-01', 'RKT-LAB-01', 'RKT-RWK-01', 'RKT-SCR-01', 'RKT-RND-01', 'RKT-PRD-01'
]);

// Baris ledger tanpa Current Sub dikelompokkan di sini
const NO_SUB = '(none)';

const toNumber = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

/** Stok per (id_product, lot, sub); productId opsional membatasi satu produk, allStatuses menghitung juga non-GOOD. */
const loadStockLines = async (queryable, { productId = null, allStatuses = false } = {}) => {
    const productFilter = productId ? 'WHERE id_product = ?' : '';
    const conditions = [];
    const params = [];
    if (productId) params.push(productId);
    if (!allStatuses) {
        conditions.push('latest.status = ?');
        params.push(GOOD_STATUS);
    }
    if (productId) {
        conditions.push('l.id_product = ?');
        params.push(productId);
    }

    const [rows] = await queryable.query(
        `SELECT l.id_product AS id_product, l.lot_num AS lot_num, l.current_sub AS current_sub,
                SUM(l.qty_in - l.qty_out) AS qty, MAX(latest.exp_date) AS exp_date, MAX(latest.status) AS status
         FROM wms_ledger l
         JOIN (
             SELECT item_code, lot_num, status, DATE_FORMAT(exp_date, '%Y-%m-%d') AS exp_date
             FROM (
                 SELECT item_code, lot_num, status, exp_date,
                        ROW_NUMBER() OVER (PARTITION BY item_code, lot_num ORDER BY trans_date DESC, id DESC) AS rn
                 FROM wms_ledger
                 ${productFilter}
             ) ranked
             WHERE rn = 1
         ) latest ON latest.item_code = l.item_code AND latest.lot_num = l.lot_num
         ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
         GROUP BY l.id_product, l.lot_num, l.current_sub`,
        params
    );

    return rows.map((r) => ({
        productId: Number(r.id_product),
        lotNumber: r.lot_num,
        sub: r.current_sub ? r.current_sub : NO_SUB,
        qty: toNumber(r.qty),
        expDate: r.exp_date || '',
        status: r.status || ''
    }));
};

const loadProducts = async (queryable) => {
    const [rows] = await queryable.query('SELECT id_product, product_code, product_name FROM products');
    return new Map(rows.map((r) => [Number(r.id_product), { productCode: r.product_code, productName: r.product_name }]));
};

/** Tanggal transaksi terakhir yang sudah ada di ledger ('YYYY-MM-DD HH:mm:ss') atau null bila ledger kosong. */
const loadDataUntil = async (queryable) => {
    const [rows] = await queryable.query("SELECT DATE_FORMAT(MAX(trans_date), '%Y-%m-%d %H:%i:%s') AS data_until FROM wms_ledger");
    return rows.length > 0 && rows[0].data_until ? rows[0].data_until : null;
};

/** Daftar sub untuk kolom: yang dikenal selalu ada (urutan tetap), sub lain dari data menyusul urut abjad. */
const listSubs = (lines) => {
    const extra = [...new Set(lines.map((l) => l.sub))].filter((s) => !KNOWN_SUBS.includes(s)).sort();
    return [...KNOWN_SUBS, ...extra];
};

const emptyBySub = (subs) => Object.fromEntries(subs.map((s) => [s, 0]));

const isZeroRow = (row) => Object.values(row.bySub).every((v) => v === 0);

/** Satu baris per lot: status, stok per sub, dan total. */
const buildLotRows = (lines, subs) => {
    const lots = new Map();
    for (const line of lines) {
        const key = `${line.productId}|${line.lotNumber}`;
        if (!lots.has(key)) {
            lots.set(key, { productId: line.productId, lotNumber: line.lotNumber, expDate: line.expDate, status: line.status, bySub: emptyBySub(subs) });
        }
        const lot = lots.get(key);
        lot.bySub[line.sub] += line.qty;
        if (!lot.expDate && line.expDate) lot.expDate = line.expDate;
    }
    return [...lots.values()].map((lot) => ({ ...lot, total: Object.values(lot.bySub).reduce((a, b) => a + b, 0) }));
};

/** Satu baris per item dari baris lot. */
const buildItemRows = (lotRows, products, subs) => {
    const items = new Map();
    for (const lot of lotRows) {
        if (!items.has(lot.productId)) items.set(lot.productId, { productId: lot.productId, bySub: emptyBySub(subs), total: 0 });
        const item = items.get(lot.productId);
        for (const sub of subs) item.bySub[sub] += lot.bySub[sub];
        item.total += lot.total;
    }
    return [...items.values()].map((item) => {
        const product = products.get(item.productId) || { productCode: '', productName: '' };
        return { ...item, productCode: product.productCode, productName: product.productName };
    });
};

const matchesSearch = (item, search) => {
    if (!search) return true;
    const needle = search.toLowerCase();
    return String(item.productCode).toLowerCase().includes(needle) || String(item.productName).toLowerCase().includes(needle);
};

const byCode = (a, b) => String(a.productCode).localeCompare(String(b.productCode));
// Kedaluwarsa terdekat dulu (FEFO); tanpa tanggal di akhir; lalu nomor lot
const byExpiryThenLot = (a, b) => {
    if (a.expDate !== b.expDate) {
        if (!a.expDate) return 1;
        if (!b.expDate) return -1;
        return a.expDate < b.expDate ? -1 : 1;
    }
    return String(a.lotNumber).localeCompare(String(b.lotNumber));
};

/**
 * Daftar stok per item (satu halaman).
 * activeSubs = sub yang tidak nol pada minimal satu lot dari SEMUA item hasil filter (bukan hanya halaman ini),
 * sehingga kolom yang disembunyikan tidak berubah saat pindah halaman atau membuka detail lot.
 * @returns {{ items, subs, activeSubs, dataUntil, totalItems }}
 */
const getItemStock = async (queryable, { search = '', includeZero = false, allStatuses = false, offset = 0, limit = 10 } = {}) => {
    const [lines, products, dataUntil] = await Promise.all([
        loadStockLines(queryable, { allStatuses }), loadProducts(queryable), loadDataUntil(queryable)
    ]);
    const subs = listSubs(lines);
    const lotRows = buildLotRows(lines, subs);
    const all = buildItemRows(lotRows, products, subs)
        .filter((item) => matchesSearch(item, search))
        .filter((item) => includeZero || !isZeroRow(item))
        .sort(byCode);
    const shownIds = new Set(all.map((item) => item.productId));
    const shownLots = lotRows.filter((lot) => shownIds.has(lot.productId));
    const activeSubs = subs.filter((s) => shownLots.some((lot) => lot.bySub[s] !== 0));
    return { items: all.slice(offset, offset + limit), subs, activeSubs, dataUntil, totalItems: all.length };
};

/**
 * Stok per lot untuk satu produk (semua lot, tanpa halaman: satu produk hanya punya puluhan sampai ratusan lot).
 * @returns {{ lots, subs, dataUntil, product }} product null bila id tidak dikenal
 */
const getLotStock = async (queryable, productId, { includeZero = false, allStatuses = false } = {}) => {
    const [lines, products, dataUntil] = await Promise.all([
        loadStockLines(queryable, { productId, allStatuses }), loadProducts(queryable), loadDataUntil(queryable)
    ]);
    const subs = listSubs(lines);
    const lots = buildLotRows(lines, subs)
        .filter((lot) => includeZero || !isZeroRow(lot))
        .sort(byExpiryThenLot);
    return { lots, subs, dataUntil, product: products.get(productId) || null };
};

module.exports = {
    GOOD_STATUS, KNOWN_SUBS, NO_SUB,
    loadStockLines, loadProducts, loadDataUntil,
    listSubs, buildLotRows, buildItemRows, isZeroRow, getItemStock, getLotStock
};
