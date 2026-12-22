const { sipuroDb: db } = require('../../../config/db');
const { loadRuleFinder } = require('../../../services/upload-trans-type/uploadTransTypeLoader');
const { SCOPE } = require('../../../services/upload-trans-type/uploadTransTypeRules');
const { loadUploadFormat } = require('../../../services/upload-format/uploadFormatLoader');
const { parseDeliveryOrderExcel } = require('../../../services/delivery-order/deliveryOrderUploadParser');
const { calculateDeliveryOrders, computeDeliveryFingerprint } = require('../../../services/delivery-order/deliveryOrderCalculator');
const { loadDeliveryOrderContext } = require('../../../services/delivery-order/deliveryOrderContextLoader');
const { commitDeliveryOrderTransaction } = require('../../../services/delivery-order/deliveryOrderCommitService');
const { runInLockedTransaction } = require('../../../utils/lockedTransaction');
const { parseActorId, assertActorExists } = require('../../../utils/actorHelper');
const { BusinessError, sendControllerError } = require('../../../utils/businessError');
const { isLedgerEnabled } = require('../../../services/wms-ledger/ledgerService');
const ledgerSupport = require('../../../services/wms-ledger/ledgerUploadSupport');

const BUSY_MESSAGE = 'Another upload is being saved. Please try again in a moment.';
const ALREADY_COMMITTED_MESSAGE = 'This delivery order file has already been committed previously.';

// Hasil DO bila hanya ledger yang disimpan (tidak ada DO atau retur baru)
const NO_DELIVERY_RESULT = Object.freeze({ uploadLogId: null, savedDoCount: 0, savedDoLineCount: 0, savedReturnCount: 0, savedRowCount: 0 });

// Ubah error duplikat database menjadi pesan yang jelas
const translateDuplicateEntry = (error) => {
    const msg = String(error.sqlMessage || error.message || '');
    if (msg.includes('file_hash') || msg.includes('process_timestamp')) {
        return new BusinessError(ALREADY_COMMITTED_MESSAGE, 409);
    }
    return new BusinessError('Duplicate data detected. Please upload the file again to refresh the preview.', 409);
};

/**
 * Commit upload Delivery Order dan retur (LOGISTIC).
 *
 * Klien mengirim ulang file Excel beserta fingerprint dari preview. Server mem-parse ulang, menghitung ulang
 * di dalam transaksi (di bawah lock bersama dengan upload lot, edit qty, dan approve close), lalu menyimpan
 * hanya jika hasilnya identik dengan preview.
 */
exports.commitDeliveryOrderUpload = async (req, res) => {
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

        // Saklar ledger dibaca sekali per permintaan; sidik dari pratinjau memuat bagian DO dan (bila menyala) ledger
        const ledgerEnabled = isLedgerEnabled();
        const clientFingerprints = ledgerSupport.splitFingerprint(clientFingerprint, ledgerEnabled);

        const { processTimestamp, fileHash, rawRows } = parseDeliveryOrderExcel(
            req.file.buffer,
            await loadRuleFinder(db, SCOPE.DO),
            await loadUploadFormat(db, SCOPE.DO)
        );

        const result = await runInLockedTransaction(db, async (connection) => {
            await assertActorExists(connection, userId);

            const [existingLogs] = await connection.query(
                'SELECT id FROM delivery_order_upload_logs WHERE file_hash = ? OR process_timestamp = ? LIMIT 1',
                [fileHash, processTimestamp]
            );
            if (existingLogs.length > 0) {
                throw new BusinessError(ALREADY_COMMITTED_MESSAGE, 409);
            }

            const { existingHashes, allProducts, stock } = await loadDeliveryOrderContext(connection, rawRows, { forUpdate: true });
            const calculation = calculateDeliveryOrders(rawRows, existingHashes, allProducts, stock);

            // Rencana ledger dihitung ulang di dalam transaksi (di bawah lock yang sama dengan semua commit upload)
            const ledgerPlan = ledgerEnabled ? await ledgerSupport.loadLedgerPlanForFile(connection, req.file.buffer) : null;

            if (computeDeliveryFingerprint(calculation) !== clientFingerprints.allocation
                || (ledgerPlan && ledgerPlan.fingerprint !== clientFingerprints.ledger)) {
                throw new BusinessError(
                    'The result has changed since the preview was generated (for example, a lot allocation was updated). Please upload the file again to review the latest preview.',
                    409
                );
            }

            // Ledger: perubahan Exp Date hanya ditimpa bila pengguna memilih "apply"; perubahan Status selalu ditimpa
            const ledgerToWrite = ledgerPlan ? ledgerSupport.selectChangesToApply(ledgerPlan, req.body && req.body.ledgerExpDate) : null;

            if (!calculation.canSave && !ledgerSupport.hasLedgerWork(ledgerToWrite)) {
                throw new BusinessError('There is no valid delivery order or return to save.', 400);
            }

            let committed = calculation.canSave
                ? await commitDeliveryOrderTransaction(connection, {
                    fileName: req.file.originalname,
                    processTimestamp,
                    fileHash,
                    userId,
                    calculation
                })
                : NO_DELIVERY_RESULT;

            if (ledgerPlan) {
                committed = {
                    ...committed,
                    ledger: await ledgerSupport.commitLedger(connection, ledgerPlan, {
                        source: 'DO',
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

        return res.json({
            success: true,
            message: 'Delivery order data successfully saved to database.',
            data: result
        });
    } catch (error) {
        const finalError = error && error.code === 'ER_DUP_ENTRY' ? translateDuplicateEntry(error) : error;

        return sendControllerError(res, finalError, {
            label: 'Commit Delivery Order Upload Error',
            fallbackMessage: 'Failed to save delivery order data. Please try again or contact the administrator.'
        });
    }
};
