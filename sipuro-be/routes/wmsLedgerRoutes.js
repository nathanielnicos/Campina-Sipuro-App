const express = require('express');
const router = express.Router();
const { listStock, listStockLots } = require('../controllers/wms-ledger/ledgerStockController');
const { requirePermission } = require('../middleware/requirePermission');

// Login sudah diwajibkan secara global di server.js (requireAuth).
// Halaman stok hanya membaca ledger; izin menu STOCK diatur Superadmin di Access Permission.
const canView = requirePermission('STOCK', 'read');

router.get('/stock', canView, listStock);
router.get('/stock/:productId/lots', canView, listStockLots);

module.exports = router;
