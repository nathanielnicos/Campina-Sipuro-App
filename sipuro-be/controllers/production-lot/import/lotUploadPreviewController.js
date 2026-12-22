const { sipuroDb: db } = require('../../../config/db');
const { loadRuleFinder } = require('../../../services/upload-trans-type/uploadTransTypeLoader');
const { SCOPE } = require('../../../services/upload-trans-type/uploadTransTypeRules');
const { loadUploadFormat } = require('../../../services/upload-format/uploadFormatLoader');
const { parseProductionExcel } = require('../../../services/production-lot/lotUploadParser');
const { calculateLotFifoAllocation, computeAllocationFingerprint } = require('../../../services/production-lot/lotAllocationCalculator');
const { loadProductionLotContext } = require('../../../services/production-lot/lotContextLoader');
const { BusinessError, sendControllerError } = require('../../../utils/businessError');
const { isLedgerEnabled } = require('../../../services/wms-ledger/ledgerService');
const ledgerSupport = require('../../../services/wms-ledger/ledgerUploadSupport');

/**
 * Preview Upload Excel Production (Lot-Centric) - Automatic FIFO based on po_headers.created_at ASC
 */
exports.previewExcelUpload = async (req, res) => {
    try {
        if (!req.file) {
            throw new BusinessError('Excel file is required.', 400);
        }

        const { processTimestamp, fileHash, rawRows, skippedRowCount = 0, skippedTransTypes = [] } = parseProductionExcel(
            req.file.buffer,
            await loadRuleFinder(db, SCOPE.LOT),
            await loadUploadFormat(db, SCOPE.LOT)
        );

        // Aturan file duplikat: hash ATAU process timestamp sama (mengacu pada tabel log lot baru)
        const [existingLogs] = await db.query(
            'SELECT id, uploaded_at FROM production_lot_upload_logs WHERE process_timestamp = ? OR file_hash = ?',
            [processTimestamp, fileHash]
        );
        const isAlreadyUploaded = existingLogs && existingLogs.length > 0;

        const { existingHashes, openPoDetails, allProducts, context } = await loadProductionLotContext(db, rawRows);

        const calculationResult = calculateLotFifoAllocation(
            rawRows,
            existingHashes,
            openPoDetails,
            allProducts,
            context
        );

        // Ledger WMS06 (hanya bila LEDGER_ENABLED=true): rencana dari SEMUA baris file; sidiknya digabung dengan sidik alokasi
        const ledgerPlan = isLedgerEnabled() ? await ledgerSupport.loadLedgerPlanForFile(db, req.file.buffer) : null;

        return res.json({
            success: true,
            data: {
                processTimestamp,
                fileHash,
                fileName: req.file.originalname,
                allocationMode: 'FIFO_LOT_CREATED_AT_ASC',
                isReupload: isAlreadyUploaded,
                warningMessage: isAlreadyUploaded ? 'This file or timestamp has been uploaded previously.' : null,
                // Dikirim kembali saat commit; server menolak jika hasil hitung ulang berbeda
                fingerprint: ledgerSupport.joinFingerprint(computeAllocationFingerprint(calculationResult), ledgerPlan),
                // Baris Excel yang dilewati karena Trans Type tidak dikenali (tidak ikut dihitung)
                skippedRowCount,
                skippedTransTypes,
                ...(ledgerPlan ? { ledger: await ledgerSupport.describeLedgerPlan(db, ledgerPlan) } : {}),
                ...calculationResult
            }
        });
    } catch (error) {
        return sendControllerError(res, error, {
            label: 'Preview Production Lot Upload Error',
            fallbackMessage: 'Failed to process the Excel file. Please try again or contact the administrator.'
        });
    }
};
