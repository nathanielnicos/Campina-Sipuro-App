const express = require('express');
const router = express.Router();
const deliveryOrderListController = require('../controllers/delivery-order/list/deliveryOrderListController');
const deliveryOrderExportController = require('../controllers/delivery-order/export/deliveryOrderExportController');
const deliveryOrderEstimatedPoController = require('../controllers/delivery-order/list/deliveryOrderEstimatedPoController');
const deliveryOrderAdjustmentController = require('../controllers/delivery-order/adjustment/deliveryOrderAdjustmentController');
const { requirePermission } = require('../middleware/requirePermission');

// Login sudah diwajibkan secara global di server.js (requireAuth). Izin per kelompok diatur Superadmin
// (menu Access Permission); awalnya: lihat DO / retur untuk PPIC, LOGISTIC, FINANCE; aksi upload untuk LOGISTIC saja; export untuk PPIC, LOGISTIC, FINANCE.
// Upload file DO sudah dimatikan: DO dan retur disinkronkan dari ledger WMS06 setelah upload lot.
const canView = requirePermission('DO', 'read');
const canUpload = requirePermission('DO', 'upload');
const canExport = requirePermission('DO', 'export');

// 1. RUTE STATIS (GET)
router.get('/mapping', canView, deliveryOrderListController.getDeliveryOrderMapping);
router.get('/estimated-po', canView, deliveryOrderEstimatedPoController.getEstimatedPo);
router.get('/estimated-po/returns', canView, deliveryOrderEstimatedPoController.getEstimatedReturnPo);
router.get('/export', canExport, deliveryOrderExportController.exportDeliveryOrderExcel);

// 2. RUTE DINAMIS (GET dengan Parameter)

// 3. RUTE ACTION / MUTASI (POST)
// Catat pengiriman tidak tercatat (tab Ready to Ship): izin DO/upload, yaitu LOGISTIC saja
router.post('/adjustments', canUpload, deliveryOrderAdjustmentController.createDeliveryAdjustment);

module.exports = router;
