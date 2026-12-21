import { useState, useCallback } from 'react';
import {
    fetchRebalanceProductsApi,
    previewAllocationRebalanceApi,
    commitAllocationRebalanceApi
} from '../../api/productionLotApi';
import { useGlobalModal } from '../../../../shared/context/ModalContext';

const REASON_MAX_LENGTH = 50;

const useRebalanceAllocation = (onRefresh) => {
    const { showConfirm, showAlert } = useGlobalModal();

    const [isOpen, setIsOpen] = useState(false);
    const [products, setProducts] = useState([]);
    const [productId, setProductId] = useState('');
    const [startDate, setStartDate] = useState('');
    const [excludedPoIds, setExcludedPoIds] = useState([]);
    const [reopenPoIds, setReopenPoIds] = useState([]);
    const [preview, setPreview] = useState(null);
    const [reason, setReason] = useState('');
    const [loadingProducts, setLoadingProducts] = useState(false);
    const [previewing, setPreviewing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const handleOpen = useCallback(async () => {
        setIsOpen(true);
        setProductId('');
        setStartDate('');
        setExcludedPoIds([]);
        setReopenPoIds([]);
        setPreview(null);
        setReason('');
        setError('');
        setLoadingProducts(true);
        const res = await fetchRebalanceProductsApi();
        if (res && res.success) {
            setProducts(res.data || []);
        } else {
            setError(res?.message || 'Failed to load products.');
        }
        setLoadingProducts(false);
    }, []);

    const handleClose = useCallback(() => {
        if (saving) return;
        setIsOpen(false);
        setPreview(null);
    }, [saving]);

    // Mengganti produk membuang pratinjau lama: yang bisa disimpan selalu hasil pratinjau produk yang sedang dipilih
    const handleProductChange = (value) => {
        setProductId(value);
        setExcludedPoIds([]);
        setReopenPoIds([]);
        setPreview(null);
        setError('');
    };

    // Mengganti tanggal mulai juga membuang pratinjau lama
    const handleStartDateChange = (value) => {
        setStartDate(value);
        setExcludedPoIds([]);
        setReopenPoIds([]);
        setPreview(null);
        setError('');
    };

    // Mencentang PO yang diabaikan tidak membuang pratinjau, tetapi pratinjau itu basi sampai Preview dijalankan lagi
    const handleTogglePo = (poDetailId) => {
        setExcludedPoIds((prev) => (prev.includes(poDetailId) ? prev.filter((id) => id !== poDetailId) : [...prev, poDetailId]));
        setError('');
    };
    // Item PO tertutup yang dibuka kembali: sama seperti PO diabaikan, pratinjau lama basi sampai Preview dijalankan lagi
    const handleToggleReopen = (poDetailId) => {
        setReopenPoIds((prev) => (prev.includes(poDetailId) ? prev.filter((id) => id !== poDetailId) : [...prev, poDetailId]));
        setError('');
    };
    const sameIds = (a, b) => {
        const sortedB = [...b].sort((x, y) => x - y);
        return a.length === b.length && [...a].sort((x, y) => x - y).every((id, i) => id === sortedB[i]);
    };
    const previewStale = Boolean(preview) && (!sameIds(excludedPoIds, preview.excludedPoIds || []) || !sameIds(reopenPoIds, preview.reopenPoIds || []));

    const handlePreview = async () => {
        if (!productId || !startDate) return;
        setPreviewing(true);
        setError('');
        setPreview(null);
        const res = await previewAllocationRebalanceApi(Number(productId), startDate, excludedPoIds, reopenPoIds);
        if (res && res.success) {
            setPreview(res.data);
        } else {
            setError(res?.message || 'Failed to preview the allocation rebalance.');
        }
        setPreviewing(false);
    };

    const executeCommit = async () => {
        setSaving(true);
        const res = await commitAllocationRebalanceApi({
            productId: Number(productId),
            startDate,
            excludedPoIds: preview.excludedPoIds || [],
            reopenPoIds: preview.reopenPoIds || [],
            fingerprint: preview.fingerprint,
            reason: reason.trim()
        });
        setSaving(false);
        if (res && res.success) {
            showAlert({ type: 'success', title: 'Success', message: res.message || 'Allocation rebalanced.' });
            setIsOpen(false);
            setPreview(null);
            if (onRefresh) onRefresh();
            return;
        }
        // Data berubah sejak pratinjau atau ada penghalang: pratinjau lama tidak boleh dipakai lagi
        setPreview(null);
        const detail = res?.problems && res.problems.length > 0 ? `\n- ${res.problems.join('\n- ')}` : '';
        showAlert({ type: 'error', title: 'Failed', message: `${res?.message || 'Failed to rebalance the allocation.'}${detail}` });
    };

    const handleCommit = () => {
        if (!preview || !preview.canApply || previewStale) return;
        if (!reason.trim()) {
            setError('Reason is required.');
            return;
        }
        setError('');
        const reopenCount = (preview.reopenPoIds || []).length;
        const reopenNote = reopenCount > 0
            ? ` ${reopenCount} closed PO item(s) will be reopened: their Force Close is cancelled and they follow the normal fulfilled status again.`
            : '';
        showConfirm({
            title: 'Rebalance Allocation',
            message: `Apply ${preview.changes.length} allocation change(s)?${reopenNote} Manual edits listed in the preview will be reversed. This cannot be undone automatically.`,
            confirmText: 'Apply Rebalance',
            onConfirm: executeCommit
        });
    };

    return {
        isOpen, products, productId, startDate, excludedPoIds, reopenPoIds, previewStale, preview, reason, error,
        loadingProducts, previewing, saving, reasonMaxLength: REASON_MAX_LENGTH,
        setReason, handleOpen, handleClose, handleProductChange, handleStartDateChange, handleTogglePo, handleToggleReopen, handlePreview, handleCommit
    };
};

export default useRebalanceAllocation;
