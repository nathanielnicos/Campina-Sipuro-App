import apiClient from '../../../shared/services/apiClient';

// Stok per sub inventory dari ledger WMS06 (hanya membaca). Dipakai halaman Stock.
const BASE = '/wms-ledger/stock';

// Satu halaman item: { success, data: [item], meta: { subs, dataUntil }, pagination }
export const getStockItems = async ({ page, limit, search, includeZero, allStatuses }) => {
    const res = await apiClient.get(BASE, {
        params: { page, limit, search: search || undefined, includeZero: includeZero ? 1 : 0, allStatuses: allStatuses ? 1 : 0 }
    });
    return res.data;
};

// Semua lot sebuah item: { success, data: [lot], meta: { subs, dataUntil, productCode, productName } }
export const getStockLots = async (productId, { includeZero, allStatuses }) => {
    const res = await apiClient.get(`${BASE}/${productId}/lots`, {
        params: { includeZero: includeZero ? 1 : 0, allStatuses: allStatuses ? 1 : 0 }
    });
    return res.data;
};
