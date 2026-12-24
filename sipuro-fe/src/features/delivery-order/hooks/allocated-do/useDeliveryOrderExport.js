import { useState, useRef } from 'react';
import { exportDeliveryOrderExcelApi } from '../../api/doApi';
import { useGlobalModal } from '../../../../shared/context/ModalContext';

/**
 * Unduh Excel DO dengan filter yang sedang aktif (pencarian dan rentang tanggal).
 * Berlaku untuk semua tampilan: file selalu berisi pengiriman, retur, dan saldo lot.
 * Rentang DO menyaring pengiriman, rentang Return menyaring retur, dan sheet lot mengikuti ketiga rentang
 * (yang nonaktif di tampilan ini dikirim kosong).
 */
export const useDeliveryOrderExport = ({
    searchQuery, fromDoDate, toDoDate, fromReturnDate, toReturnDate, fromCompletedDate, toCompletedDate
}) => {
    const { showAlert } = useGlobalModal();
    const [exporting, setExporting] = useState(false);
    // Guard sinkron terhadap klik ganda (state bisa terlambat diperbarui)
    const exportingRef = useRef(false);

    const handleExportExcel = async () => {
        if (exportingRef.current) return;
        exportingRef.current = true;
        setExporting(true);

        const res = await exportDeliveryOrderExcelApi({
            search: searchQuery, fromDoDate, toDoDate, fromReturnDate, toReturnDate, fromCompletedDate, toCompletedDate
        });

        exportingRef.current = false;
        setExporting(false);

        if (!res?.success) {
            showAlert({
                type: 'error',
                title: 'Export Failed',
                message: res?.message || 'Failed to export Excel file.'
            });
        }
    };

    return { exporting, handleExportExcel };
};

export default useDeliveryOrderExport;
