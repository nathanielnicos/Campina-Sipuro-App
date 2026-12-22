-- Izin menu "Stock" (halaman stok per sub inventory), untuk tahap 6 ledger WMS06.
-- Menambah 10 baris (5 kelompok x aksi read dan export) ke access_permissions.
-- Awalnya hanya PPIC dan LOGISTIC yang boleh melihat dan mengekspor; kelompok lain bisa diatur Superadmin
-- di halaman Access Permission. Aman dijalankan berulang: baris yang sudah ada tidak diubah.
-- Jalankan di database lokal dan di TiDB.

INSERT INTO `access_permissions` (`group_code`, `menu_code`, `action`, `is_allowed`) VALUES
('CUSTOMER',   'STOCK', 'read',   0),
('SUPERADMIN', 'STOCK', 'read',   0),
('PPIC',       'STOCK', 'read',   1),
('LOGISTIC',   'STOCK', 'read',   1),
('FINANCE',    'STOCK', 'read',   0),
('CUSTOMER',   'STOCK', 'export', 0),
('SUPERADMIN', 'STOCK', 'export', 0),
('PPIC',       'STOCK', 'export', 1),
('LOGISTIC',   'STOCK', 'export', 1),
('FINANCE',    'STOCK', 'export', 0)
ON DUPLICATE KEY UPDATE `id` = `id`;

-- Pemeriksaan (harus 10 baris):
-- SELECT group_code, action, is_allowed FROM access_permissions WHERE menu_code = 'STOCK' ORDER BY action, group_code;
