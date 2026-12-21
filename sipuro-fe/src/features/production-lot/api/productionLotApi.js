import axios from '../../../shared/services/apiClient';
import { API_BASE_URL } from '../../../shared/services/config';
import { saveBlobResponse, readBlobErrorMessage } from '../../../shared/utils/downloadBlob';

const BASE_URL = `${API_BASE_URL}/production-lot`;

export const fetchLotMapping = async (page = 1, limit = 10, filters = {}) => {
    try {
        const response = await axios.get(`${BASE_URL}/mapping`, {
            params: { page, limit, ...filters }
        });
        return response.data;
    } catch (error) {
        console.error('Error fetching lot mapping:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to fetch lot mapping.' };
    }
};

export const previewProductionLotApi = async (formData) => {
    try {
        const response = await axios.post(`${BASE_URL}/upload/preview`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return response.data;
    } catch (error) {
        console.error('Error previewing production file:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to read the production file.' };
    }
};

// payload berupa FormData: file Excel yang sama dengan saat preview, userId, dan fingerprint hasil preview.
// Server menghitung ulang alokasi dari file tersebut dan menolak jika hasilnya berbeda dari preview.
export const confirmProductionLotApi = async (payload) => {
    try {
        const response = await axios.post(`${BASE_URL}/upload/commit`, payload, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return response.data;
    } catch (error) {
        console.error('Error confirming production:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to save allocation data.' };
    }
};

// Ekspor mapping ke Excel dengan filter yang sama dengan daftar mapping (tanpa halaman dan urutan).
export const exportLotExcelApi = async (filters = {}) => {
    try {
        const response = await axios.get(`${BASE_URL}/export`, {
            params: filters,
            responseType: 'blob'
        });
        saveBlobResponse(response, 'Export_Production_Lot.xlsx');
        return { success: true };
    } catch (error) {
        console.error('Error exporting lot mapping:', error);
        return {
            success: false,
            message: await readBlobErrorMessage(error, 'Failed to download Excel file.')
        };
    }
};

// Ubah qty alokasi. payload: { newAllocatedQty, reason }. Pelaku dari token login di server.
export const updateLotAllocationQtyApi = async (allocationId, payload) => {
    try {
        const response = await axios.patch(`${BASE_URL}/allocations/${allocationId}/qty`, payload);
        return response.data;
    } catch (error) {
        console.error('Error updating allocation quantity:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to update allocated quantity.' };
    }
};

export const fetchLotAllocationLogsApi = async (allocationId, page = 1, limit = 10) => {
    try {
        const response = await axios.get(`${BASE_URL}/allocations/${allocationId}/logs`, {
            params: { page, limit }
        });
        return response.data;
    } catch (error) {
        console.error('Error fetching allocation logs:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to fetch allocation history.' };
    }
};

// Rebalance alokasi: produk yang punya lot (pilihan di layar), pratinjau (tidak menyimpan), dan commit.
export const fetchRebalanceProductsApi = async () => {
    try {
        const response = await axios.get(`${BASE_URL}/allocations/rebalance/products`);
        return response.data;
    } catch (error) {
        console.error('Error fetching rebalance products:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to load products.' };
    }
};

// startDate (YYYY-MM-DD, wajib): hanya lot yang selesai pada tanggal itu atau sesudahnya yang disusun ulang.
// excludedPoIds: item PO yang tidak boleh menerima alokasi. reopenPoIds: item PO tertutup (Force Close) yang dibuka kembali.
export const previewAllocationRebalanceApi = async (productId, startDate, excludedPoIds = [], reopenPoIds = []) => {
    try {
        const response = await axios.post(`${BASE_URL}/allocations/rebalance/preview`, { productId, startDate, excludedPoIds, reopenPoIds });
        return response.data;
    } catch (error) {
        console.error('Error previewing allocation rebalance:', error);
        return { success: false, message: error.response?.data?.message || 'Failed to preview the allocation rebalance.' };
    }
};

// payload: { productId, startDate, excludedPoIds, reopenPoIds, fingerprint, reason }. Pelaku dari token login di server; hasil dihitung ulang di server.
export const commitAllocationRebalanceApi = async (payload) => {
    try {
        const response = await axios.post(`${BASE_URL}/allocations/rebalance/commit`, payload);
        return response.data;
    } catch (error) {
        console.error('Error committing allocation rebalance:', error);
        const data = error.response?.data;
        const problems = data?.details?.problems;
        return {
            success: false,
            message: data?.message || 'Failed to rebalance the allocation.',
            problems: Array.isArray(problems) ? problems : []
        };
    }
};
