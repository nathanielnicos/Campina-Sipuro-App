'use strict';

/**
 * Aturan pembacaan wms_ledger untuk Delivery Order, dikumpulkan di satu tempat.
 * Tulis jenis transaksi dengan huruf kecil; lokasi = kolom Current Sub di WMS.
 */

// Menjadi Delivery Order saat sinkron
const ISSUE_TYPES = Object.freeze(['sales order issue', 'int order intr ship']);
// Menjadi retur saat sinkron
const RETURN_TYPES = Object.freeze(['rma receipt']);
// Mengurangi (issue) atau menambah kembali (receipt) Sisa di Ready to Ship, tanpa membuat DO
const OTHER_MOVEMENT_TYPES = Object.freeze(['miscellaneous issue', 'miscellaneous receipt']);
// Stok di lokasi ini tidak akan dikirim: retur dan scrap
const NOT_SHIPPABLE_SUBS = Object.freeze(['RKT-WHR-01', 'RKT-SCR-01']);

// Hanya untuk konstanta di berkas ini, bukan untuk masukan pengguna
const sqlList = (values) => values.map((v) => `'${v}'`).join(', ');

module.exports = { ISSUE_TYPES, RETURN_TYPES, OTHER_MOVEMENT_TYPES, NOT_SHIPPABLE_SUBS, sqlList };
