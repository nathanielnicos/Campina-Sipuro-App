const { sipuroDb: db } = require('../../../config/db');
const { loadRuleFinder } = require('../../../services/upload-trans-type/uploadTransTypeLoader');
const { SCOPE } = require('../../../services/upload-trans-type/uploadTransTypeRules');
const { loadUploadFormat } = require('../../../services/upload-format/uploadFormatLoader');
const { parseProductionExcel } = require('../../../services/production-lot/lotUploadParser');
const { calculateLotFifoAllocation, computeAllocationFingerprint } = require('../../../services/production-lot/lotAllocationCalculator');
const { loadProductionLotContext } = require('../../../services/production-lot/lotContextLoader');
const { commitProductionAllocationTransaction } = require('../../../services/production-lot/lotCommitService');
const { runInLockedTransaction } = require('../../../utils/lockedTransaction');
const { parseActorId, assertActorExists } = require('../../../utils/actorHelper');
const { BusinessError, sendControllerError } = require('../../../utils/businessError');
const { isLedgerEnabled } = require('../../../services/wms-ledger/ledgerService');
const ledgerSupport = require('../../../services/wms-ledger/ledgerUploadSupport');
const { syncDeliveriesFromLedger } = require('../../../services/delivery-order/deliveryOrderLedgerSync');

const BUSY_MESSAGE = 'Another production lot upload is being saved. Please try again in a moment.';

// Hasil alokasi bila hanya ledger yang disimpan (tidak ada alokasi baru)
const NO_ALLOCATION_RESULT = Object.freeze({ uploadLogId: null, savedBatchCount: 0, savedLotCount: 0, savedRowCount: 0, allocationCount: 0 });

// Ubah error duplikat database menjadi pesan yang jelas
const translateDuplicateEntry = (error) => {
    const msg = String(error.sqlMessage || error.message || '');
    if (msg.includes('file_hash') || msg.includes('process_timestamp')) {
        return new BusinessError('This production lot allocation file has already been committed previously.', 409);
    }
    if (msg.includes('batch_number') || msg.includes('lot_number')) {
        return new BusinessError('A batch or lot number was created by another process. Please upload the file again to refresh the preview.', 409);
    }
    return new BusinessError('Duplicate data detected. Please upload the file again to refresh the preview.', 409);
};

// DO dan retur dari ledger, di transaksi terpisah: bila gagal, upload lot tetap tersimpan
const syncDeliveries = async (meta) => {
    try {
        const sync = await runInLockedTransaction(db, (connection) => syncDeliveriesFromLedger(connection, meta), { busyMessage: BUSY_MESSAGE });
        if (sync.skipped.length > 0) console.warn('Delivery sync skipped rows:', sync.skipped.slice(0, 50));
        if (sync.savedDoLineCount + sync.savedReturnCount + sync.skippedCount === 0) return { sync: null, note: '' };
        return {
            sync,
            note: ` From the ledger: ${sync.savedDoLineCount} delivery line(s) and ${sync.savedReturnCount} return line(s) added, ${sync.skippedCount} skipped.`
        };
    } catch (error) {
        console.error('Delivery sync error:', error);
        return { sync: { failed: true }, note: ' Warning: deliveries could not be synced from the ledger. It will be retried on the next upload.' };
    }
};

/**
 * Commit / Save Production Lot Allocation Results (PPIC)
 *
 * Client mengirim ulang file Excel (multipart) beserta fingerprint dari preview.
 * Server mem-parse ulang, menghitung ulang alokasi lot di dalam transaksi (dengan lock),
 * lalu menyimpan hanya jika hasilnya identik dengan preview.
 */
exports.commitExcelAllocation = async (req, res) => {
    try {
        if (!req.file) {
            throw new BusinessError('Excel file is required.', 400);
        }

        // Pelaku selalu dari token login; userId dari body diabaikan.
        const userId = parseActorId(req);

        const clientFingerprint = String((req.body && req.body.fingerprint) || '').trim();
        if (!clientFingerprint) {
            throw new BusinessError('Preview fingerprint is missing. Please upload the file again.', 400);
        }

        // Saklar ledger dibaca sekali per permintaan; sidik dari pratinjau memuat bagian alokasi dan (bila menyala) ledger
        const ledgerEnabled = isLedgerEnabled();
        const clientFingerprints = ledgerSupport.splitFingerprint(clientFingerprint, ledgerEnabled);

        const { processTimestamp, fileHash, rawRows } = parseProductionExcel(
            req.file.buffer,
            await loadRuleFinder(db, SCOPE.LOT),
            await loadUploadFormat(db, SCOPE.LOT)
        );

        // Commit upload berjalan satu per satu (lintas instance serverless)
        const result = await runInLockedTransaction(db, async (connection) => {
            await assertActorExists(connection, userId);

            // Aturan duplikat merujuk ke tabel baru: production_lot_upload_logs
            const [existingLogs] = await connection.query(
                'SELECT id FROM production_lot_upload_logs WHERE file_hash = ? OR process_timestamp = ? LIMIT 1',
                [fileHash, processTimestamp]
            );
            if (existingLogs.length > 0) {
                throw new BusinessError('This production lot allocation file has already been committed previously.', 409);
            }

            const { existingHashes, openPoDetails, allProducts, context } = await loadProductionLotContext(
                connection,
                rawRows,
                { forUpdate: true }
            );

            const calculation = calculateLotFifoAllocation(rawRows, existingHashes, openPoDetails, allProducts, context);

            // Rencana ledger dihitung ulang di dalam transaksi (di bawah lock yang sama dengan semua commit upload)
            const ledgerPlan = ledgerEnabled ? await ledgerSupport.loadLedgerPlanForFile(connection, req.file.buffer) : null;

            if (computeAllocationFingerprint(calculation) !== clientFingerprints.allocation
                || (ledgerPlan && ledgerPlan.fingerprint !== clientFingerprints.ledger)) {
                throw new BusinessError(
                    'The allocation result has changed since the preview was generated (for example, a PO was updated). Please upload the file again to review the latest preview.',
                    409
                );
            }

            // Ledger: perubahan Exp Date hanya ditimpa bila pengguna memilih "apply"; perubahan Status selalu ditimpa
            const ledgerToWrite = ledgerPlan ? ledgerSupport.selectChangesToApply(ledgerPlan, req.body && req.body.ledgerExpDate) : null;
            const hasAllocation = calculation.previewResults.length > 0;

            if (!hasAllocation && !ledgerSupport.hasLedgerWork(ledgerToWrite)) {
                throw new BusinessError('There is no valid lot allocation to save.', 400);
            }

            let committed = hasAllocation
                ? await commitProductionAllocationTransaction(connection, {
                    fileName: req.file.originalname,
                    processTimestamp,
                    fileHash,
                    userId,
                    calculation
                })
                : NO_ALLOCATION_RESULT;

            if (ledgerPlan) {
                committed = {
                    ...committed,
                    ledger: await ledgerSupport.commitLedger(connection, ledgerPlan, {
                        source: 'LOT',
                        fileName: req.file.originalname,
                        processTimestamp,
                        fileHash,
                        userId,
                        expDateChoice: req.body && req.body.ledgerExpDate
                    })
                };
            }
            return committed;
        }, { busyMessage: BUSY_MESSAGE });

        const { sync, note } = result.ledger
            ? await syncDeliveries({ fileName: req.file.originalname, fileHash, userId })
            : { sync: null, note: '' };

        return res.json({
            success: true,
            message: `Production lot allocation successfully saved to database.${note}`,
            data: sync ? { ...result, deliverySync: sync } : result
        });
    } catch (error) {
        const finalError = error && error.code === 'ER_DUP_ENTRY' ? translateDuplicateEntry(error) : error;

        return sendControllerError(res, finalError, {
            label: 'Commit Production Lot Allocation Error',
            fallbackMessage: 'Failed to save production lot allocation. Please try again or contact the administrator.'
        });
    }
};
