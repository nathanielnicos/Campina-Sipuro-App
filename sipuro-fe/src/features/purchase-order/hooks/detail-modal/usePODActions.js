import { useState } from 'react';
import { savePO, cancelPOApi, updatePOStatusApi } from '../../api/poApi';
import { useGlobalModal } from '../../../../shared/context/ModalContext';
import { PO_STATUS, MAX_ITEM_QTY, PO_TEXT_MAX_LENGTH } from '../../../../shared/constants/po';
import { AMOUNT_TOO_LARGE_MESSAGE } from '../../../../shared/utils/money';

export const usePODActions = ({ poId, onSuccess }) => {
    // Simpan jenis aksi yang sedang loading: 'SAVE', 'SAVE_DRAFT', 'SUBMIT', 'CANCEL', 'APPROVE', 'REJECT', atau null
    const [actionLoading, setActionLoading] = useState(null);

    // Akses fungsi modal global
    const { showConfirm, showAlert } = useGlobalModal();

    // Fungsi internal untuk eksekusi API Save/Submit PO
    const executeSavePO = async (targetStatus, formData, loadingType) => {
        const { deliveryAddress, description, items, poStatus } = formData;

        const payload = {
            // Identitas pembuat/pengubah dan perusahaan diambil server dari token login.
            // Harga, total, PPN, dan satuan dihitung server, sehingga tidak dikirim dari sini.
            status: targetStatus,
            delivery_address: deliveryAddress,
            description,
            items: items.map((item) => ({
                po_detail_id: item.po_detail_id || undefined,
                id_product: item.id_product,
                qty: Number(item.qty)
            }))
        };

        try {
            setActionLoading(loadingType);
            const result = await savePO(poId, payload);
            if (result.success) {
                const msg = targetStatus === PO_STATUS.DRAFT
                    ? 'PO saved as Draft successfully!'
                    : (poId && poStatus === PO_STATUS.WAITING ? 'PO updated successfully!' : 'PO submitted successfully!');

                showAlert({
                    type: 'success',
                    title: 'Success',
                    message: msg
                });

                if (onSuccess) onSuccess();
            } else {
                showAlert({
                    type: 'error',
                    title: 'Failed',
                    message: 'Failed to save PO: ' + (result.message || 'An error occurred.')
                });
            }
        } catch (err) {
            console.error('Error submitting PO:', err);
            showAlert({
                type: 'error',
                title: 'Connection Error',
                message: 'A connection error occurred while saving the PO.'
            });
        } finally {
            setActionLoading(null);
        }
    };

    const handleSubmit = (e, formData) => {
        if (e) e.preventDefault();

        // Mengambil target_status dari tombol yang diklik (Save as Draft / Submit PO)
        const targetStatus = e?.nativeEvent?.submitter?.getAttribute('value') || PO_STATUS.WAITING;

        const { items } = formData;

        const invalidItem = items.find((i) => !i.id_product || i.qty <= 0);
        if (invalidItem) {
            showAlert({
                type: 'warning',
                title: 'Validation Error',
                message: 'Please select a product and ensure Quantity is greater than 0 for all rows.'
            });
            return;
        }

        const unavailableItem = items.find((i) => i.price_unavailable);
        if (unavailableItem) {
            showAlert({
                type: 'warning',
                title: 'Validation Error',
                message: `"${unavailableItem.product_name}" is no longer available. Please remove it before saving.`
            });
            return;
        }

        const overLimitItem = items.find((i) => Number(i.qty) > MAX_ITEM_QTY);
        if (overLimitItem) {
            showAlert({
                type: 'warning',
                title: 'Validation Error',
                message: 'Quantity per row cannot exceed 1.000.000.000.'
            });
            return;
        }

        if (formData.isTooLarge) {
            showAlert({
                type: 'warning',
                title: 'Validation Error',
                message: AMOUNT_TOO_LARGE_MESSAGE
            });
            return;
        }

        let confirmTitle = 'Save Changes';
        let confirmMsg = 'Are you sure you want to save changes to this PO?';

        if (targetStatus === PO_STATUS.DRAFT) {
            confirmTitle = 'Save as Draft';
            confirmMsg = 'Are you sure you want to save this PO as Draft?';
        } else if (targetStatus === PO_STATUS.WAITING) {
            confirmTitle = 'Submit PO';
            confirmMsg = poId
                ? 'Are you sure you want to submit this PO for confirmation?'
                : 'Are you sure you want to create and submit this new PO?';
        }

        let loadingType = 'SAVE';
        if (targetStatus === PO_STATUS.DRAFT) {
            loadingType = 'SAVE_DRAFT';
        } else if (targetStatus === PO_STATUS.WAITING) {
            loadingType = poId && formData.poStatus === PO_STATUS.WAITING ? 'SAVE' : 'SUBMIT';
        }

        // Tampilkan Modal Konfirmasi Global
        showConfirm({
            title: confirmTitle,
            message: confirmMsg,
            onConfirm: () => executeSavePO(targetStatus, formData, loadingType)
        });
    };

    const handleCancelPO = () => {
        showConfirm({
            title: 'Cancel PO',
            message: 'Are you sure you want to cancel this PO?',
            isDanger: true,
            confirmText: 'Yes, Cancel PO',
            onConfirm: async () => {
                try {
                    setActionLoading('CANCEL');
                    const result = await cancelPOApi(poId);
                    if (result.success) {
                        showAlert({
                            type: 'success',
                            title: 'Success',
                            message: 'PO cancelled successfully!'
                        });
                        if (onSuccess) onSuccess();
                    } else {
                        showAlert({
                            type: 'error',
                            title: 'Failed',
                            message: 'Failed to cancel PO: ' + result.message
                        });
                    }
                } catch (err) {
                    console.error('Error canceling PO:', err);
                    showAlert({
                        type: 'error',
                        title: 'Error',
                        message: 'An error occurred while cancelling the PO.'
                    });
                } finally {
                    setActionLoading(null);
                }
            }
        });
    };

    const handleUpdateStatus = (newStatus) => {
        const targetAction = newStatus === PO_STATUS.REJECTED ? 'REJECT' : 'APPROVE';

        if (newStatus === PO_STATUS.REJECTED) {
            // Tampilkan Modal Prompt Teks untuk alasan Reject
            showConfirm({
                title: 'Reject PO',
                message: 'Please enter the reason for rejecting this Purchase Order:',
                type: 'prompt',
                inputLabel: 'Rejection Reason',
                maxLength: PO_TEXT_MAX_LENGTH,
                isDanger: true,
                confirmText: 'Reject PO',
                onConfirm: (notes) => executeStatusUpdate(PO_STATUS.REJECTED, notes, targetAction)
            });
        } else if (newStatus === PO_STATUS.APPROVED) {
            showConfirm({
                title: 'Approve PO',
                message: 'Are you sure you want to APPROVE this PO?',
                confirmText: 'Approve',
                onConfirm: () => executeStatusUpdate(PO_STATUS.APPROVED, '', targetAction)
            });
        } else {
            showConfirm({
                title: 'Update PO Status',
                message: `Are you sure you want to change PO status to ${newStatus}?`,
                onConfirm: () => executeStatusUpdate(newStatus, '', targetAction)
            });
        }
    };

    const executeStatusUpdate = async (status, notes, targetAction) => {
        try {
            setActionLoading(targetAction);
            const result = await updatePOStatusApi(poId, status, notes);

            if (result.success) {
                const successMsg = status === PO_STATUS.REJECTED
                    ? 'PO rejected successfully!'
                    : (status === PO_STATUS.APPROVED ? 'PO approved successfully!' : `PO status successfully updated to ${status}!`);

                showAlert({
                    type: 'success',
                    title: 'Success',
                    message: successMsg
                });

                if (onSuccess) onSuccess();
            } else {
                showAlert({
                    type: 'error',
                    title: 'Failed',
                    message: result.message || 'Failed to update PO status.'
                });
            }
        } catch (err) {
            console.error('Error updating status:', err);
            showAlert({
                type: 'error',
                title: 'Connection Error',
                message: 'A server connection error occurred.'
            });
        } finally {
            setActionLoading(null);
        }
    };

    return {
        actionLoading,
        handleSubmit,
        handleCancelPO,
        handleUpdateStatus
    };
};
