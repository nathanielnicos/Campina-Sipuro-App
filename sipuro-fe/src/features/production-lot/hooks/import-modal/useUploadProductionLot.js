import { useState, useRef } from 'react';
import {
    previewProductionLotApi,
    confirmProductionLotApi
} from '../../api/productionLotApi';
import { useGlobalModal } from '../../../../shared/context/ModalContext';
import { formatQty } from '../../../../shared/utils/formatters';
import { ledgerHasWork, describeLedgerSave, describeLedgerOnlySave } from '../../../../shared/utils/ledgerPreview';

// Qty bernilai minus ditampilkan dengan tanda minus
const formatSignedQty = (value) => {
    const n = Number(value) || 0;
    return n < 0 ? `-${formatQty(Math.abs(n))}` : formatQty(n);
};

export const useUploadProductionLot = ({ onSuccessSave }) => {
    // Context Modal Global
    const { showAlert, showConfirm } = useGlobalModal();

    const fileInputRef = useRef(null);
    // File yang dipakai saat preview. Dikirim ulang saat commit agar server menghitung ulang dari file yang sama,
    // walaupun user mengubah isi input file setelah preview.
    const previewFileRef = useRef(null);
    // Guard sinkron terhadap klik ganda (state `saving` bisa terlambat diperbarui)
    const savingRef = useRef(false);

    const [uploading, setUploading] = useState(false);

    const [previewData, setPreviewData] = useState(null);
    const [isPreviewOpen, setIsPreviewOpen] = useState(false);
    const [saving, setSaving] = useState(false);

    // Reset state & clear HTML file input value
    const handleResetUploadState = () => {
        setIsPreviewOpen(false);
        setPreviewData(null);
        previewFileRef.current = null;
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };

    const handleUploadSubmit = async (e) => {
        if (e && e.preventDefault) e.preventDefault();

        const actualFile = fileInputRef.current && fileInputRef.current.files[0];
        if (!actualFile) {
            showAlert({
                type: 'warning',
                title: 'No File Selected',
                message: 'Please select an Excel file first!'
            });
            return;
        }

        setUploading(true);

        try {
            // SOLUSI: Baca isi file ke memory (ArrayBuffer) agar kebal dari ERR_UPLOAD_FILE_CHANGED
            const fileBuffer = await actualFile.arrayBuffer();
            const memoryFile = new File([fileBuffer], actualFile.name, {
                type: actualFile.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            });

            const formData = new FormData();
            formData.append('file', memoryFile);

            const res = await previewProductionLotApi(formData);
            setUploading(false);

            if (res && res.success) {
                // Simpan salinan memory, bukan pointer file disk
                previewFileRef.current = memoryFile;
                setPreviewData(res.data);
                setIsPreviewOpen(true);
            } else {
                showAlert({
                    type: 'error',
                    title: 'Upload Failed',
                    message: res?.message || 'Failed to process file.'
                });
                if (fileInputRef.current) fileInputRef.current.value = '';
            }
        } catch (err) {
            setUploading(false);
            showAlert({
                type: 'error',
                title: 'Upload Error',
                message: 'An error occurred while uploading the file.'
            });
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    // Fungsi internal untuk eksekusi penyimpanan setelah konfirmasi disetujui.
    const executeConfirmSave = async (options = {}) => {
        if (savingRef.current) return;

        const fileToCommit = previewFileRef.current;
        if (!previewData || !fileToCommit) {
            showAlert({
                type: 'error',
                title: 'Save Failed',
                message: 'The preview file is no longer available. Please upload the file again.'
            });
            return;
        }

        savingRef.current = true;
        setSaving(true);

        try {
            const payload = new FormData();
            payload.append('file', fileToCommit);
            payload.append('fingerprint', previewData.fingerprint || '');
            // Pilihan untuk perubahan Exp Date di ledger stok; hanya dibaca server bila ledger aktif
            if (options.ledgerExpDate) payload.append('ledgerExpDate', options.ledgerExpDate);

            const res = await confirmProductionLotApi(payload);

            if (res && res.success) {
                showAlert({
                    type: 'success',
                    title: 'Success',
                    message: res.message || 'Successfully saved!'
                });
                handleResetUploadState();
                if (onSuccessSave) onSuccessSave();
            } else {
                showAlert({
                    type: 'error',
                    title: 'Save Failed',
                    message: res?.message || 'An error occurred.'
                });
            }
        } catch (err) {
            showAlert({
                type: 'error',
                title: 'Save Error',
                message: 'An error occurred while saving the data.'
            });
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    // options: { ledgerExpDate } dari modal preview (klik pada tombol tanpa argumen ini tetap aman)
    const handleConfirmSave = async (options) => {
        const choice = options && typeof options.ledgerExpDate === 'string' ? options.ledgerExpDate : '';
        if (!previewData || savingRef.current) return;

        // Guard Tambahan: Jika file reupload, hentikan proses simpan
        if (previewData.isReupload) {
            showAlert({
                type: 'warning',
                title: 'Cannot Save',
                message: previewData.warningMessage || 'This file has already been uploaded previously.'
            });
            return;
        }

        // Server menentukan apakah ada data yang bisa disimpan; ledger stok (bila aktif) juga dihitung
        if (!previewData.canSave && !ledgerHasWork(previewData.ledger, choice)) {
            showAlert({
                type: 'warning',
                title: 'No Data',
                message: 'No valid data available to save.'
            });
            return;
        }

        const results = previewData.previewResults || [];
        const lotCount = results.length; // Disesuaikan merepresentasikan jumlah lot/grup valid
        const rowCount = previewData.summary?.validRowCount ?? 0;
        const totalQty = results.reduce((sum, b) => sum + (Number(b.totalQtyOutput) || 0), 0);

        showConfirm({
            title: 'Confirm Save Lot Allocation',
            // Diubah dari batch(es) menjadi lot(s) agar sesuai dengan konteks fitur baru
            message: previewData.canSave
                ? `Save ${lotCount} lot(s) (${rowCount} rows, ${formatSignedQty(totalQty)} pcs) to PO allocation?${describeLedgerSave(previewData.ledger, choice)}`
                : describeLedgerOnlySave(previewData.ledger, choice),
            confirmText: 'Save',
            onConfirm: () => executeConfirmSave({ ledgerExpDate: choice })
        });
    };

    const handleRejectPreview = () => {
        handleResetUploadState();
    };

    return {
        fileInputRef,
        uploading,
        previewData,
        isPreviewOpen,
        saving,
        handleUploadSubmit,
        handleConfirmSave,
        handleRejectPreview
    };
};
