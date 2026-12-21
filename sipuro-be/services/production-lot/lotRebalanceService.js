'use strict';

/**
 * Penyusunan ulang alokasi lot (rebalance) satu produk: pratinjau dan commit.
 * Pratinjau tidak menyimpan apa pun. Commit menghitung ulang di dalam transaksi ber-lock dan hanya menyimpan
 * bila sidik jari hasilnya sama dengan yang dilihat pengguna (seperti upload): semua atau tidak sama sekali.
 */

const { BusinessError } = require('../../utils/businessError');
const { parseIdParam } = require('../../utils/queryParams');
const { loadRebalanceInput } = require('./lotRebalanceLoader');
const { calculateRebalance, computeRebalanceFingerprint } = require('./lotRebalanceCalculator');
const { persistAllocationItems } = require('./lotAllocationPersist');
const { reopenClosedPoItems } = require('./lotPoReopen');
const { allocationKey } = require('./lotAllocationRules');
const { parseReason } = require('./lotAllocationAdjustService');

const SYNC_REASON = 'Auto status sync after allocation rebalance';

const parseProductId = (raw) => parseIdParam(raw, 'Product ID');

const parseFingerprint = (raw) => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!/^[0-9a-f]{64}$/.test(value)) {
        throw new BusinessError('Preview fingerprint is required. Please run the preview again.', 400);
    }
    return value;
};

// Batas awal rebalance (wajib): hanya lot yang selesai pada tanggal ini atau sesudahnya yang disusun ulang.
const parseStartDate = (raw) => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
    if (!date || date.toISOString().slice(0, 10) !== value) {
        throw new BusinessError('Start date is required (format YYYY-MM-DD).', 400);
    }
    return value;
};

// Daftar item PO (opsional): ID bilangan bulat positif; duplikat digabung dan diurutkan.
const MAX_PO_ITEM_IDS = 200;
const parsePoIdList = (raw, label) => {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > MAX_PO_ITEM_IDS) {
        throw new BusinessError(`${label} must be a list of at most ${MAX_PO_ITEM_IDS} IDs.`, 400);
    }
    const ids = raw.map((v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim())) ? Number(v) : NaN));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
        throw new BusinessError(`${label} must be positive integer IDs.`, 400);
    }
    return [...new Set(ids)].sort((a, b) => a - b);
};
// Item PO yang diabaikan: tidak boleh menerima alokasi dari rebalance ini
const parseExcludedPoIds = (raw) => parsePoIdList(raw, 'Excluded PO items');
// Item PO yang dibuka kembali: Force Close dibatalkan, item ikut menerima alokasi
const parseReopenPoIds = (raw) => parsePoIdList(raw, 'Reopened PO items');

// Produk yang punya lot (pilihan produk di layar rebalance); kode lama dan baru satu keluarga dipilih salah satunya.
const PRODUCT_LIST_LIMIT = 500;
const listRebalanceProducts = async (queryable) => {
    const [rows] = await queryable.query(
        `SELECT p.id_product, p.product_code, p.product_name
         FROM products p
         WHERE EXISTS (SELECT 1 FROM lots l WHERE l.id_product = p.id_product)
         ORDER BY p.product_code ASC
         LIMIT ?`,
        [PRODUCT_LIST_LIMIT]
    );
    return rows;
};

const previewRebalance = async (queryable, { productId, startDate, excludedPoIds = [], reopenPoIds = [] }) => {
    const input = await loadRebalanceInput(queryable, productId);
    const calculation = calculateRebalance({ ...input, startDate, excludedPoIds, reopenPoIds });
    return { ...calculation, fingerprint: computeRebalanceFingerprint(calculation) };
};

const commitRebalance = async (connection, { productId, startDate, excludedPoIds = [], reopenPoIds = [], fingerprint, reason, userId }) => {
    const input = await loadRebalanceInput(connection, productId, { forUpdate: true });
    const calculation = calculateRebalance({ ...input, startDate, excludedPoIds, reopenPoIds });

    if (calculation.blockers.length > 0) {
        throw new BusinessError('The allocation cannot be rebalanced.', 422, { problems: calculation.blockers });
    }
    if (computeRebalanceFingerprint(calculation) !== fingerprint) {
        throw new BusinessError('The allocation data has changed since the preview. Please run the preview again.', 409);
    }
    if (calculation.changes.length === 0) {
        throw new BusinessError('There is nothing to rebalance.', 400);
    }

    const items = new Map();
    calculation.changes.forEach((c) => {
        items.set(allocationKey(c.poDetailId, c.lotId, c.batchId), {
            poDetailId: c.poDetailId,
            lotId: c.lotId,
            batchId: c.batchId,
            addedQty: c.finalQty - c.currentQty,
            rowStatus: c.rowStatus,
            transTypes: [...new Set(c.steps.map((s) => s.transType))],
            steps: c.steps
        });
    });

    // Force Close dibatalkan lebih dulu (item Active, alokasi Force Closed -> Open) agar penggeseran dan sinkron status berlaku normal
    if (calculation.reopenPoIds.length > 0) {
        await reopenClosedPoItems(connection, { poDetailIds: calculation.reopenPoIds, userId });
    }

    const { allocationCount } = await persistAllocationItems(connection, {
        items,
        userId,
        reason,
        syncReason: SYNC_REASON,
        problemsMessage: 'The rebalanced allocation would exceed or go below the PO quantity limits. Please run the preview again.'
    });

    return {
        productId: calculation.productId,
        changedAllocationCount: allocationCount,
        reversedManualEditCount: calculation.reversals.length,
        reopenedPoItemCount: calculation.reopenPoIds.length,
        poItemStatusChangeCount: calculation.poSummary.filter((p) => p.statusBefore !== p.statusAfter).length
    };
};

module.exports = { parseProductId, parseStartDate, parseExcludedPoIds, parseReopenPoIds, parseFingerprint, parseReason, listRebalanceProducts, previewRebalance, commitRebalance };
