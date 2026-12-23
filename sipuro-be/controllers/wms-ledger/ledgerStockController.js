'use strict';

/**
 * Halaman stok per sub inventory (hanya membaca ledger WMS06).
 *   GET /api/wms-ledger/stock                 -> satu halaman item
 *   GET /api/wms-ledger/stock/:productId/lots -> semua lot sebuah item
 */

const { sipuroDb: db } = require('../../config/db');
const { BusinessError, sendControllerError } = require('../../utils/businessError');
const { asText, parseIdParam, parsePageParams } = require('../../utils/queryParams');
const { isLedgerEnabled } = require('../../services/wms-ledger/ledgerService');
const stock = require('../../services/wms-ledger/ledgerStock');

const MAX_SEARCH_LENGTH = 100;

// Saklar ledger mati: ledger belum dipakai dan tabelnya mungkin belum ada, jadi tidak ada query sama sekali
const assertLedgerEnabled = () => {
    if (!isLedgerEnabled()) {
        throw new BusinessError('The stock ledger is not enabled. Set LEDGER_ENABLED=true on the server first.', 409);
    }
};

const parseFlag = (value) => ['1', 'true'].includes(asText(value).toLowerCase());

exports.listStock = async (req, res) => {
    try {
        assertLedgerEnabled();
        const { page, limit, offset } = parsePageParams(req.query, { defaultLimit: 10, maxLimit: 100 });
        const search = asText(req.query.search).slice(0, MAX_SEARCH_LENGTH);
        const includeZero = parseFlag(req.query.includeZero);
        const allStatuses = parseFlag(req.query.allStatuses);

        const result = await stock.getItemStock(db, { search, includeZero, allStatuses, offset, limit });

        return res.json({
            success: true,
            data: result.items,
            meta: { subs: result.subs, activeSubs: result.activeSubs, dataUntil: result.dataUntil },
            pagination: {
                currentPage: page,
                limit,
                totalItems: result.totalItems,
                totalPages: Math.max(1, Math.ceil(result.totalItems / limit))
            }
        });
    } catch (error) {
        return sendControllerError(res, error, {
            label: 'List Stock Error',
            fallbackMessage: 'Failed to load the stock data. Please try again or contact the administrator.'
        });
    }
};

exports.listStockLots = async (req, res) => {
    try {
        assertLedgerEnabled();
        const productId = parseIdParam(req.params.productId, 'product');
        const includeZero = parseFlag(req.query.includeZero);
        const allStatuses = parseFlag(req.query.allStatuses);

        const result = await stock.getLotStock(db, productId, { includeZero, allStatuses });
        if (!result.product) {
            throw new BusinessError('Product not found.', 404);
        }

        return res.json({
            success: true,
            data: result.lots,
            meta: { subs: result.subs, dataUntil: result.dataUntil, productCode: result.product.productCode, productName: result.product.productName }
        });
    } catch (error) {
        return sendControllerError(res, error, {
            label: 'List Stock Lots Error',
            fallbackMessage: 'Failed to load the lot stock. Please try again or contact the administrator.'
        });
    }
};
