const { sipuroDb } = require('../../../config/db');
const { getWibDate } = require('../../../utils/dateHelper');
const { sendControllerError } = require('../../../utils/businessError');
const { parseDeliveryOrderExportRequest } = require('../../../services/delivery-order/deliveryOrderFilters');
const { fetchExportData } = require('../../../services/delivery-order/deliveryOrderExportQuery');
const { fetchLotExport } = require('../../../services/delivery-order/deliveryOrderExportLedger');
const { buildExportWorkbookBuffer, buildExportFileName } = require('../../../services/delivery-order/deliveryOrderExportWorkbook');

/**
 * Ekspor Delivery Order (pengiriman, retur, saldo lot, ledger lot) ke Excel dengan filter yang sama dengan daftar DO.
 */
exports.exportDeliveryOrderExcel = async (req, res) => {
    try {
        const filters = parseDeliveryOrderExportRequest(req.query);
        const data = await fetchExportData(sipuroDb, filters, { withLotBalance: false });
        const lots = await fetchLotExport(sipuroDb, filters.lots);
        const buffer = buildExportWorkbookBuffer({ ...data, ...lots });
        const filename = buildExportFileName(getWibDate());

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
        res.setHeader('Content-Length', buffer.length);

        return res.status(200).end(buffer);
    } catch (error) {
        return sendControllerError(res, error, {
            label: 'Error exporting delivery orders',
            fallbackMessage: 'Failed to export Excel data.'
        });
    }
};
