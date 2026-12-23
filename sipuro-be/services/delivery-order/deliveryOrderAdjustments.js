'use strict';

/**
 * Catatan penyesuaian pengiriman per lot ("Catat pengiriman tidak tercatat").
 *
 * Latar: sebagian pengiriman lama tidak pernah tercatat di SIPURO, sehingga lot itu masih tampil punya Sisa
 * (Ready to Ship) padahal fisiknya sudah keluar. Catatan ini menganggap sejumlah pcs sebagai "sudah terkirim"
 * tanpa mengubah apa pun yang lain:
 *  - Alokasi PO, qty lot (lots.adjusted_qty), Delivery Order, dan retur TIDAK berubah.
 *  - Hanya menambah baris (tanpa ubah / hapus). Koreksi = catatan baru bernilai lawan (qty negatif).
 *  - qty_pcs positif = dianggap terkirim (mengurangi Sisa lot); negatif = koreksi (menambah Sisa lagi).
 *  - Kuota upload DO dan batas "alokasi tidak boleh di bawah qty terkirim" TIDAK memakai catatan ini.
 *
 * Sisa lot di sini memakai rumus yang sama dengan Ready to Ship dan tampilan Lot Number:
 *   Sisa = (produksi bersih upload + lots.adjusted_qty) - (DO - retur + penyesuaian)
 * Penulisan harus di dalam transaksi ber-lock (utils/lockedTransaction); BEGIN/COMMIT diatur pemanggil.
 */

const { BusinessError } = require('../../utils/businessError');
const { parseIdParam } = require('../../utils/queryParams');

const COLLATE = 'COLLATE utf8mb4_unicode_ci';
const NOTE_MAX_LENGTH = 50;
const MAX_QTY = 2147483647; // batas kolom INT

const num = (value) => Number(value) || 0;
const formatQty = (value) => Number(value).toLocaleString('id-ID');

// ---------- Pembacaan input (murni) ----------

const parseLotId = (raw) => parseIdParam(raw, 'Lot ID');

// Bilangan bulat bukan nol; negatif = koreksi atas catatan sebelumnya
const parseQty = (raw) => {
    const isNumber = typeof raw === 'number';
    const isDigits = typeof raw === 'string' && /^[+-]?\d+$/.test(raw.trim());
    const value = isNumber ? raw : (isDigits ? Number(raw.trim()) : NaN);

    if (!Number.isInteger(value) || value === 0 || Math.abs(value) > MAX_QTY) {
        throw new BusinessError('Quantity must be a whole number and cannot be zero.', 400);
    }
    return value;
};

const parseNote = (raw) => {
    const note = typeof raw === 'string' ? raw.trim() : '';
    if (!note) {
        throw new BusinessError('Note is required.', 400);
    }
    if (note.length > NOTE_MAX_LENGTH) {
        throw new BusinessError(`Note must be at most ${NOTE_MAX_LENGTH} characters.`, 400);
    }
    return note;
};

// ---------- Saldo lot ----------

/**
 * Saldo satu lot (lots.id): qty lot, terkirim, retur, penyesuaian, dan Sisa. null bila lot tidak ada.
 * Terkirim dan retur dicocokkan lewat (nomor lot, id produk lot), sama seperti Ready to Ship.
 */
const fetchLotAdjustmentBalance = async (queryable, lotId) => {
    const [[lot]] = await queryable.query(
        `SELECT l.id AS lot_id, l.lot_number, l.id_product, l.adjusted_qty, p.product_code
         FROM lots l JOIN products p ON p.id_product = l.id_product
         WHERE l.id = ?`,
        [lotId]
    );
    if (!lot) return null;

    const [[production]] = await queryable.query(
        `SELECT COALESCE(SUM(CASE t.direction WHEN 'IN' THEN u.qty_pac ELSE -u.qty_pac END), 0) AS net_all
         FROM production_lot_upload_details u
         JOIN (SELECT trans_type, MIN(direction) AS direction FROM upload_trans_types
               WHERE scope = 'LOT' AND is_active = 1 GROUP BY trans_type) t
           ON t.trans_type ${COLLATE} = u.trans_type ${COLLATE}
         WHERE u.lot_number ${COLLATE} = ? AND u.item_code ${COLLATE} = ?`,
        [lot.lot_number, lot.product_code]
    );
    const [[delivered]] = await queryable.query(
        `SELECT COALESCE(SUM(qty_pcs), 0) AS total FROM delivery_order_lots WHERE lot_number ${COLLATE} = ? AND product_id = ?`,
        [lot.lot_number, lot.id_product]
    );
    const [[returned]] = await queryable.query(
        `SELECT COALESCE(SUM(qty_pcs), 0) AS total FROM delivery_returns WHERE lot_number ${COLLATE} = ? AND product_id = ?`,
        [lot.lot_number, lot.id_product]
    );
    const [[adjusted]] = await queryable.query(
        'SELECT COALESCE(SUM(qty_pcs), 0) AS total FROM lot_delivery_adjustments WHERE lot_id = ?',
        [lotId]
    );

    const qtyLot = num(production && production.net_all) + num(lot.adjusted_qty);
    const deliveredPcs = num(delivered && delivered.total);
    const returnedPcs = num(returned && returned.total);
    const adjustedPcs = num(adjusted && adjusted.total);

    return {
        lotId: lot.lot_id,
        lotNumber: lot.lot_number,
        productCode: lot.product_code,
        qtyLot,
        deliveredPcs,
        returnedPcs,
        adjustedPcs,
        balancePcs: qtyLot - (deliveredPcs - returnedPcs + adjustedPcs)
    };
};

// ---------- Aksi ----------

/**
 * Mencatat satu penyesuaian.
 * Aturan: qty positif tidak boleh melebihi Sisa lot; koreksi (negatif) tidak boleh melebihi total penyesuaian yang sudah tercatat.
 */
const createLotAdjustment = async (connection, { lotId, qty, note, userId }) => {
    const balance = await fetchLotAdjustmentBalance(connection, lotId);
    if (!balance) {
        throw new BusinessError('Lot not found.', 404);
    }

    if (qty > 0 && qty > balance.balancePcs) {
        throw new BusinessError(
            `Quantity exceeds the remaining quantity of this lot (${formatQty(Math.max(0, balance.balancePcs))} remaining).`,
            400
        );
    }
    if (qty < 0 && balance.adjustedPcs + qty < 0) {
        throw new BusinessError(
            `A correction cannot exceed the adjustments already recorded for this lot (${formatQty(balance.adjustedPcs)} recorded).`,
            400
        );
    }

    const [result] = await connection.query(
        'INSERT INTO lot_delivery_adjustments (lot_id, qty_pcs, note, created_by) VALUES (?, ?, ?, ?)',
        [lotId, qty, note, userId]
    );

    return {
        id: result.insertId,
        lotId,
        lotNumber: balance.lotNumber,
        productCode: balance.productCode,
        qtyPcs: qty,
        balanceBefore: balance.balancePcs,
        balanceAfter: balance.balancePcs - qty
    };
};

module.exports = {
    NOTE_MAX_LENGTH,
    MAX_QTY,
    formatQty,
    parseLotId,
    parseQty,
    parseNote,
    fetchLotAdjustmentBalance,
    createLotAdjustment
};
