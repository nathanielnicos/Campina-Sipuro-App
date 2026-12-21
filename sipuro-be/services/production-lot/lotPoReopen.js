'use strict';

/**
 * Membuka kembali item PO yang sudah di-force close (Closed / Partially Closed) sebagai bagian dari rebalance:
 *  - item PO kembali Active dan alasan close dibersihkan (seperti saat pengajuan close ditolak),
 *  - alokasi Force Closed pada item itu menjadi Open (status akhir Open/Closed ditentukan sinkronisasi status
 *    setelah alokasi digeser: Closed bila terpenuhi penuh, selain itu Open), dengan riwayat per alokasi,
 *  - riwayat PO (header dan item) dicatat dengan alasan yang jelas.
 * qty alokasi tidak diubah di sini (pergeserannya dilakukan persistAllocationItems sesudahnya), jadi pengiriman (DO) tidak tersentuh.
 *
 * Dipanggil di dalam transaksi ber-lock (rebalance) dan setelah item PO terkunci.
 */

const { BusinessError } = require('../../utils/businessError');
const { logPOHeader, logPODetails } = require('../purchase-order/poLogHelper');
const { logAllocationUpdate } = require('./lotAllocationLog');
const { refreshBatchStatuses } = require('./lotStatusService');
const { ALLOCATION_STATUS, PO_DETAIL_STATUS } = require('./lotAllocationRules');
const { REOPENABLE_DETAIL_STATUSES } = require('./lotRebalanceTypes');

const REOPEN_REASON = 'Force close canceled by rebalance'; // maksimum 50 karakter (kolom alasan)
// Jenis riwayat PO yang sudah ada: item kembali Active dan alasan close dibersihkan (sama dengan penolakan close)
const REOPEN_LOG_ACTION = 'REJECT_CLOSE_ITEM';
const CONFLICT_MESSAGE = 'A PO item to reopen was just updated by someone else. Please run the preview again.';

/**
 * @param {Array<number>} poDetailIds item PO yang dibuka kembali (hasil perhitungan rebalance)
 * @returns {Promise<{ reopenedCount: number, allocationCount: number }>}
 */
const reopenClosedPoItems = async (connection, { poDetailIds, userId }) => {
    const ids = [...new Set((poDetailIds || []).map(Number))].sort((a, b) => a - b);
    if (ids.length === 0) return { reopenedCount: 0, allocationCount: 0 };

    const [details] = await connection.query(
        `SELECT po_detail_id, po_header_id, id_product, qty, base_qty, total_price, status
         FROM po_details
         WHERE po_detail_id IN (?) AND deleted_at IS NULL
         ORDER BY po_detail_id
         FOR UPDATE`,
        [ids]
    );
    if (details.length !== ids.length || details.some((d) => !REOPENABLE_DETAIL_STATUSES.includes(d.status))) {
        throw new BusinessError(CONFLICT_MESSAGE, 409);
    }

    const [update] = await connection.query(
        `UPDATE po_details SET status = ?, close_reason = NULL
         WHERE po_detail_id IN (?) AND status IN (?)`,
        [PO_DETAIL_STATUS.ACTIVE, ids, REOPENABLE_DETAIL_STATUSES]
    );
    if (update.affectedRows !== ids.length) throw new BusinessError(CONFLICT_MESSAGE, 409);

    // Alokasi Force Closed menjadi Open; status akhirnya (Open/Closed) diatur sinkronisasi status setelah penggeseran
    const [forceClosed] = await connection.query(
        `SELECT id, po_detail_id, lot_id, id_batch, allocated_qty, status
         FROM po_lot_allocations
         WHERE po_detail_id IN (?) AND status = ?
         ORDER BY id
         FOR UPDATE`,
        [ids, ALLOCATION_STATUS.FORCE_CLOSED]
    );
    if (forceClosed.length > 0) {
        await connection.query(
            `UPDATE po_lot_allocations SET status = ?, updated_by = ?
             WHERE id IN (?) AND status = ?`,
            [ALLOCATION_STATUS.OPEN, userId, forceClosed.map((a) => a.id), ALLOCATION_STATUS.FORCE_CLOSED]
        );
        await logAllocationUpdate(connection, forceClosed.map((a) => ({
            allocation_id: a.id,
            po_detail_id: a.po_detail_id,
            lot_id: a.lot_id,
            id_batch: a.id_batch,
            old_allocated_qty: Number(a.allocated_qty) || 0,
            new_allocated_qty: Number(a.allocated_qty) || 0,
            old_status: ALLOCATION_STATUS.FORCE_CLOSED,
            new_status: ALLOCATION_STATUS.OPEN,
            reason: REOPEN_REASON,
            created_by: userId
        })), userId);
        await refreshBatchStatuses(connection, [...new Set(forceClosed.map((a) => a.id_batch))]);
    }

    // Riwayat PO: satu catatan per header, berisi item-item yang dibuka kembali
    const byHeader = new Map();
    details.forEach((d) => {
        if (!byHeader.has(d.po_header_id)) byHeader.set(d.po_header_id, []);
        byHeader.get(d.po_header_id).push(d);
    });
    for (const [poHeaderId, list] of [...byHeader.entries()].sort((a, b) => a[0] - b[0])) {
        const logId = await logPOHeader(connection, {
            poHeaderId,
            actionType: REOPEN_LOG_ACTION,
            oldStatus: null,
            newStatus: null,
            actionBy: userId,
            reason: REOPEN_REASON
        });
        await logPODetails(connection, logId, list.map((d) => ({
            po_detail_id: d.po_detail_id,
            id_product: d.id_product,
            old_qty: d.qty,
            new_qty: d.qty,
            old_base_qty: d.base_qty,
            new_base_qty: d.base_qty,
            old_total_price: d.total_price,
            new_total_price: d.total_price,
            old_status: d.status,
            new_status: PO_DETAIL_STATUS.ACTIVE
        })));
    }

    return { reopenedCount: ids.length, allocationCount: forceClosed.length };
};

module.exports = { REOPEN_REASON, REOPEN_LOG_ACTION, reopenClosedPoItems };
