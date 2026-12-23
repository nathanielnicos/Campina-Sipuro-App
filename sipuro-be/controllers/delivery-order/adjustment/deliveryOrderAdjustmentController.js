const { sipuroDb: db } = require('../../../config/db');
const { runInLockedTransaction } = require('../../../utils/lockedTransaction');
const { parseActorId, assertActorExists } = require('../../../utils/actorHelper');
const { sendControllerError } = require('../../../utils/businessError');
const adjustments = require('../../../services/delivery-order/deliveryOrderAdjustments');

const BUSY_MESSAGE = 'Another change is being saved. Please try again in a moment.';

/**
 * Catat pengiriman tidak tercatat untuk satu lot (LOGISTIC, izin DO/upload).
 * Pelaku selalu dari token login; userId dari body diabaikan. Input dibaca dulu, sebelum koneksi dan lock apa pun.
 */
exports.createDeliveryAdjustment = async (req, res) => {
    try {
        const userId = parseActorId(req);
        const body = req.body || {};
        const lotId = adjustments.parseLotId(body.lotId);
        const qty = adjustments.parseQty(body.qty);
        const note = adjustments.parseNote(body.note);

        const result = await runInLockedTransaction(db, async (connection) => {
            await assertActorExists(connection, userId);
            return adjustments.createLotAdjustment(connection, { lotId, qty, note, userId });
        }, { busyMessage: BUSY_MESSAGE });

        const message = result.qtyPcs > 0
            ? `${adjustments.formatQty(result.qtyPcs)} pcs of lot ${result.lotNumber} recorded as delivered.`
            : `Correction of ${adjustments.formatQty(Math.abs(result.qtyPcs))} pcs for lot ${result.lotNumber} recorded.`;

        return res.status(201).json({ success: true, message, data: result });
    } catch (error) {
        return sendControllerError(res, error, {
            label: 'Create Delivery Adjustment Error',
            fallbackMessage: 'Failed to record the delivery adjustment. Please try again or contact the administrator.'
        });
    }
};
