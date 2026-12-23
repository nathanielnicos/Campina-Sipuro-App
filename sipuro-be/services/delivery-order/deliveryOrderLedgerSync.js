'use strict';

/**
 * Sinkron Delivery Order dan retur dari ledger WMS06 (dipanggil di dalam transaksi yang sudah terkunci).
 *  - Sales order issue dan Int Order Intr Ship -> DO; RMA Receipt -> retur. Hanya baris berstatus GOOD.
 *  - Anti-ganda: per (nomor kirim/retur, item, lot) hanya SELISIH LEBIH ledger terhadap data SIPURO yang ditambahkan.
 *    Data lama (termasuk yang sudah dikonversi, sehingga lebih besar dari ledger) tidak disentuh.
 *  - Aturan kuota dan retur sama dengan upload DO (kalkulator dan penyimpanan yang sama).
 *    Baris yang ditolak tidak disimpan, sehingga dicoba lagi pada sinkron berikutnya.
 */

const crypto = require('crypto');
const { calculateDeliveryOrders } = require('./deliveryOrderCalculator');
const { loadDeliveryOrderContext } = require('./deliveryOrderContextLoader');
const { commitDeliveryOrderTransaction } = require('./deliveryOrderCommitService');
const { TRANS_TYPE } = require('./deliveryOrderRules');
const { ISSUE_TYPES, RETURN_TYPES, sqlList } = require('./deliveryLedgerRules');

const LEDGER_SQL = `
    SELECT CASE WHEN LOWER(CONVERT(trans_type USING utf8mb4)) IN (${sqlList(RETURN_TYPES)}) THEN 'RETURN' ELSE 'ISSUE' END AS direction,
           shipment_num, item_code, lot_num,
           SUM(COALESCE(qty_in, 0)) AS qty_in, SUM(COALESCE(qty_out, 0)) AS qty_out,
           DATE_FORMAT(MIN(trans_date), '%Y-%m-%d %H:%i:%s') AS trans_datetime
    FROM wms_ledger
    WHERE LOWER(CONVERT(trans_type USING utf8mb4)) IN (${sqlList([...ISSUE_TYPES, ...RETURN_TYPES])})
      AND UPPER(status) = 'GOOD'
    GROUP BY direction, shipment_num, item_code, lot_num`;

const DO_SQL = `
    SELECT o.do_number AS reference_num, p.product_code, d.lot_number, SUM(d.qty_pcs) AS qty
    FROM delivery_order_lots d
    JOIN delivery_orders o ON o.id = d.delivery_order_id
    JOIN products p ON p.id_product = d.product_id
    GROUP BY o.do_number, p.product_code, d.lot_number`;

const RETURN_SQL = `
    SELECT r.return_number AS reference_num, p.product_code, r.lot_number, SUM(r.qty_pcs) AS qty
    FROM delivery_returns r
    JOIN products p ON p.id_product = r.product_id
    GROUP BY r.return_number, p.product_code, r.lot_number`;

const text = (value) => String(value === null || value === undefined ? '' : value).trim();
const keyOf = (...parts) => parts.map((p) => text(p).toUpperCase()).join('\u0000');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Baris ledger yang belum tercatat di SIPURO, dalam bentuk baris kalkulator DO (fungsi murni). */
const buildSyncRows = (ledgerGroups, doTotals, returnTotals) => {
    const toMap = (totals) => new Map(totals.map((t) => [keyOf(t.reference_num, t.product_code, t.lot_number), Number(t.qty)]));
    const recorded = { ISSUE: toMap(doTotals), RETURN: toMap(returnTotals) };

    const rows = [];
    let notWholeCount = 0;

    ledgerGroups.forEach((g) => {
        const isReturn = g.direction === 'RETURN';
        const net = isReturn ? Number(g.qty_in) - Number(g.qty_out) : Number(g.qty_out) - Number(g.qty_in);
        const done = recorded[g.direction].get(keyOf(g.shipment_num, g.item_code, g.lot_num)) || 0;
        const qty = Math.round((net - done) * 10000) / 10000;

        if (!(qty > 0)) return;
        if (!Number.isInteger(qty)) {
            notWholeCount += 1;
            return;
        }

        const transType = isReturn ? TRANS_TYPE.RETURN : TRANS_TYPE.ISSUE;
        const referenceNum = text(g.shipment_num);
        const itemCode = text(g.item_code);
        const lotNumber = text(g.lot_num);

        rows.push({
            excelRowNumber: rows.length + 1,
            transType,
            transDateTime: g.trans_datetime,
            referenceNum,
            itemCode,
            lotNumber,
            lotStatus: 'GOOD',
            qty,
            qtyIsWhole: true,
            rawQtyText: String(qty),
            // "done" ikut di sidik agar selisih susulan untuk kunci yang sama tetap berbeda
            rowHash: sha256(['LEDGER', transType, referenceNum, itemCode, lotNumber, done, qty].join('|'))
        });
    });

    return { rows, notWholeCount };
};

const syncDeliveriesFromLedger = async (connection, { fileName, fileHash, userId }) => {
    const [ledgerGroups] = await connection.query(LEDGER_SQL);
    const [doTotals] = await connection.query(DO_SQL);
    const [returnTotals] = await connection.query(RETURN_SQL);

    const { rows, notWholeCount } = buildSyncRows(ledgerGroups, doTotals, returnTotals);
    const result = { savedDoLineCount: 0, savedReturnCount: 0, skippedCount: notWholeCount, skipped: [] };
    if (rows.length === 0) return result;

    const { existingHashes, allProducts, stock } = await loadDeliveryOrderContext(connection, rows, { forUpdate: true });
    const calculation = calculateDeliveryOrders(rows, existingHashes, allProducts, stock);
    const { unallocatedRows, unregisteredRows, duplicateRows } = calculation.categorizedDetails;

    result.skippedCount += unallocatedRows.length + unregisteredRows.length + duplicateRows.length;
    result.skipped = unallocatedRows.map((r) => ({
        referenceNum: r.referenceNum, itemCode: r.itemCode, lotNumber: r.lotNumber, qty: r.qty, reason: r.reason
    }));

    if (!calculation.canSave) return result;

    // Sidik dan waktu dibuat sendiri agar tidak bentrok dengan log upload DO untuk file Excel yang sama
    const [[clock]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS now_text");
    const saved = await commitDeliveryOrderTransaction(connection, {
        fileName,
        processTimestamp: clock.now_text,
        fileHash: sha256(['LEDGER-SYNC', fileHash, ...calculation.categorizedDetails.newRows.map((r) => r.rowHash)].join('|')),
        userId,
        calculation
    });

    return { ...result, savedDoLineCount: saved.savedDoLineCount, savedReturnCount: saved.savedReturnCount };
};

module.exports = { buildSyncRows, syncDeliveriesFromLedger };
