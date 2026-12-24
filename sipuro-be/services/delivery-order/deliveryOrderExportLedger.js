'use strict';

/**
 * Data lot untuk ekspor Delivery Order. Lot yang dipilih dan angkanya sama dengan tampilan Lot Number
 * (filter dan perhitungan ledger yang sama), sehingga file tidak bisa berbeda dari layar.
 *  - lotLedger  : satu baris per pergerakan; jumlah Qty per lot = saldo akhir.
 *  - lotBalance : satu baris per (produk, lot).
 */

const { BusinessError } = require('../../utils/businessError');
const { chunk } = require('../../utils/arrayUtils');
const { LOT_FROM_SQL } = require('./deliveryOrderFilters');
const { loadLotLedger } = require('./deliveryOrderQuery');
const { fetchLotStock } = require('./deliveryOrderTotals');
const { stockKey } = require('./deliveryOrderRules');

const MAX_LEDGER_ROWS = 20000;

const TYPE_NAMES = { LOT: 'Production', DO: 'Delivery', RETURN: 'Return', ADJUSTMENT: 'Unrecorded Delivery', MISC: 'Miscellaneous' };
const HELD_NAMES = { 'RKT-WHR-01': 'Held in Returns', 'RKT-SCR-01': 'Held in Scrap' };

const pad = (n) => String(n).padStart(2, '0');

// Driver bisa mengembalikan Date atau teks; keduanya dijadikan teks tanpa pergeseran zona waktu
const dateText = (value) => {
    if (!value) return null;
    if (!(value instanceof Date)) return String(value);
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
        + ` ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
};

const tooMany = () => new BusinessError(
    `Too many lot rows to export. The maximum is ${MAX_LEDGER_ROWS}. Please narrow the filters.`, 400
);

/** Baris ledger (hasil shapeByLot) menjadi baris sheet Lot Ledger. */
const toLedgerRow = (row) => ({
    lot_number: row.lot_number,
    product_code: row.product_code,
    product_name: row.product_name,
    completed_at: dateText(row.actual_completed_datetime),
    expired_date: dateText(row.expired_date),
    type: row.entry_type === 'HELD' ? (HELD_NAMES[row.entry_number] || 'Held') : (TYPE_NAMES[row.entry_type] || row.entry_type),
    reference: row.entry_number,
    entry_at: dateText(row.entry_type === 'LOT' ? row.actual_completed_datetime : row.entry_datetime),
    qty_pcs: row.signed_qty_pcs,
    qty_ctn: row.signed_qty_ctn,
    balance_pcs: row.balance_pcs,
    note: row.data_note || null
});

/** Ringkasan per (produk, lot) dari baris ledger; allocated = Map stockKey -> qty (fungsi murni). */
const summarizeLots = (rows, allocated) => {
    const lots = new Map();
    rows.forEach((row) => {
        const key = stockKey(row.product_code, row.lot_number);
        if (!lots.has(key)) {
            lots.set(key, {
                product_code: row.product_code, product_name: row.product_name, lot_number: row.lot_number,
                allocated_qty: Number(allocated.get(key)) || 0,
                delivered_qty: 0, returned_qty: 0, lot_qty: Number(row.qty_lot) || 0, other_out_qty: 0,
                note: row.data_note || null
            });
        }
        const lot = lots.get(key);
        const qty = Number(row.qty_pcs) || 0;
        if (row.entry_type === 'DO') lot.delivered_qty += qty;
        else if (row.entry_type === 'RETURN') lot.returned_qty += qty;
        else if (row.entry_type !== 'LOT') lot.other_out_qty += qty;
    });
    return [...lots.values()].sort((a, b) =>
        String(a.product_code).localeCompare(String(b.product_code)) || String(a.lot_number).localeCompare(String(b.lot_number)));
};

/** @param {{ whereSql, params }} filter kondisi tampilan Lot Number */
const fetchLotExport = async (db, filter) => {
    const [keyRows] = await db.query(
        `SELECT l.lot_number AS key_id ${LOT_FROM_SQL} WHERE ${filter.whereSql} GROUP BY l.lot_number ORDER BY l.lot_number ASC`,
        filter.params
    );
    const keys = keyRows.map((r) => r.key_id);
    if (keys.length > MAX_LEDGER_ROWS) throw tooMany();

    const rows = [];
    const allocated = new Map();
    for (const part of chunk(keys, 500)) {
        rows.push(...await loadLotLedger(db, null, part));
        if (rows.length > MAX_LEDGER_ROWS) throw tooMany();
        const stock = await fetchLotStock(db, part);
        stock.allocated.forEach((qty, key) => allocated.set(key, qty));
    }

    return { lotLedger: rows.map(toLedgerRow), lotBalance: summarizeLots(rows, allocated) };
};

module.exports = { MAX_LEDGER_ROWS, fetchLotExport, toLedgerRow, summarizeLots };
