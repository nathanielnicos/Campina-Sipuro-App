'use strict';

/**
 * Aturan bersama ledger WMS06: satu baris ledger = satu baris laporan RORCWMS06 untuk item yang terdaftar di SIPURO.
 * Satu-satunya tempat yang mendefinisikan kolom ledger (kunci pengaturan Upload Format, nama properti, kolom database,
 * tipe, batas panjang) dan mana yang ikut identitas baris.
 *
 *  identity  : ikut row_hash. Dua baris dengan identitas sama dianggap baris yang sama.
 *  mutable   : Status dan Exp Date. Boleh berubah pada baris yang sama (status lot di laporan adalah status SAAT INI),
 *              sehingga tidak ikut row_hash; perubahannya menimpa baris lama dan dicatat di wms_ledger_changes.
 *  Item Desc : disimpan sebagai keterangan tetapi tidak ikut identitas (nama barang bisa diganti tanpa mengubah transaksi).
 *
 * Kunci (key) sama dengan kunci kolom di Setting > Upload Format (tahap pemetaan kolom menambahkan kunci yang sama).
 */

// Batas jumlah baris data (berisi Trans Type) per file untuk ledger. Berbeda dari MAX_UPLOAD_ROWS yang hanya
// menghitung baris trans type terdaftar, karena ledger menerima semua baris item terdaftar.
const MAX_LEDGER_ROWS = 15000;

// Pemisah nilai saat menghitung row_hash (karakter kontrol, tidak muncul di data laporan)
const IDENTITY_SEPARATOR = '\u001f';

const MAX_ERROR_ROWS_SHOWN = 5;

const TYPE = Object.freeze({
    TEXT: 'TEXT',
    DATETIME: 'DATETIME',
    DATE: 'DATE',
    QTY_WHOLE: 'QTY_WHOLE',
    QTY_DECIMAL: 'QTY_DECIMAL'
});

const MODE = Object.freeze({ NORMAL: 'NORMAL', LEDGER_ONLY: 'LEDGER_ONLY' });
const SOURCE = Object.freeze({ LOT: 'LOT', DO: 'DO', LEDGER: 'LEDGER' });

const FIELD_CHANGE = Object.freeze({ STATUS: 'STATUS', EXP_DATE: 'EXP_DATE' });

const field = (key, prop, column, label, type, options = {}) => Object.freeze({
    key,
    prop,
    column,
    label,
    type,
    required: Boolean(options.required),
    identity: options.identity !== false,
    maxLength: options.maxLength || null,
    defaultColumn: options.defaultColumn
});

// Urutan di sini = urutan perhitungan row_hash. JANGAN diubah setelah ada data: hash lama tidak akan cocok lagi.
const FIELDS = Object.freeze([
    field('TRANS_DATE', 'transDate', 'trans_date', 'Trans Date', TYPE.DATETIME, { required: true, defaultColumn: 'B' }),
    field('ITEM', 'itemCode', 'item_code', 'Item', TYPE.TEXT, { required: true, maxLength: 50, defaultColumn: 'C' }),
    field('ITEM_DESC', 'itemDesc', 'item_desc', 'Item Desc', TYPE.TEXT, { identity: false, maxLength: 255, defaultColumn: 'D' }),
    field('DOC_SOURCE', 'docSource', 'doc_source', 'Doc Source', TYPE.TEXT, { maxLength: 100, defaultColumn: 'E' }),
    field('FROM_SUB', 'fromSub', 'from_sub', 'From Sub', TYPE.TEXT, { maxLength: 50, defaultColumn: 'F' }),
    field('FROM_LOC', 'fromLoc', 'from_loc', 'From Loc', TYPE.TEXT, { maxLength: 100, defaultColumn: 'G' }),
    field('TO_SUB', 'toSub', 'to_sub', 'To Sub', TYPE.TEXT, { maxLength: 50, defaultColumn: 'H' }),
    field('TO_LOC', 'toLoc', 'to_loc', 'To Loc', TYPE.TEXT, { maxLength: 100, defaultColumn: 'I' }),
    field('TRANS_TYPE', 'transType', 'trans_type', 'Trans Type', TYPE.TEXT, { required: true, maxLength: 100, defaultColumn: 'J' }),
    field('LOT_NUMBER', 'lotNum', 'lot_num', 'Lot Num', TYPE.TEXT, { required: true, maxLength: 100, defaultColumn: 'K' }),
    field('STATUS', 'status', 'status', 'Status', TYPE.TEXT, { identity: false, maxLength: 30, defaultColumn: 'L' }),
    field('PALLET_NUM', 'palletNum', 'pallet_num', 'Pallet Num', TYPE.TEXT, { maxLength: 50, defaultColumn: 'M' }),
    field('MACHINE_NO', 'machineNo', 'machine_no', 'Machine No', TYPE.TEXT, { maxLength: 50, defaultColumn: 'N' }),
    field('SUPPLIER_LOT_NO', 'supplierLotNo', 'supplier_lot_no', 'Supplier Lot No', TYPE.TEXT, { maxLength: 100, defaultColumn: 'O' }),
    field('EXP_DATE', 'expDate', 'exp_date', 'Exp Date', TYPE.DATE, { identity: false, defaultColumn: 'P' }),
    field('QTY_IN', 'qtyIn', 'qty_in', 'Qty In (Primary)', TYPE.QTY_WHOLE, { required: true, defaultColumn: 'Q' }),
    field('QTY_IN_DEFAULT', 'qtyInDefault', 'qty_in_default', 'Qty In (Default)', TYPE.QTY_DECIMAL, { defaultColumn: 'R' }),
    field('QTY_IN_PALLET', 'qtyInPallet', 'qty_in_pallet', 'Qty In (Pallet)', TYPE.QTY_DECIMAL, { defaultColumn: 'S' }),
    field('QTY_OUT', 'qtyOut', 'qty_out', 'Qty Out (Primary)', TYPE.QTY_WHOLE, { required: true, defaultColumn: 'T' }),
    field('QTY_OUT_DEFAULT', 'qtyOutDefault', 'qty_out_default', 'Qty Out (Default)', TYPE.QTY_DECIMAL, { defaultColumn: 'U' }),
    field('QTY_OUT_PALLET', 'qtyOutPallet', 'qty_out_pallet', 'Qty Out (Pallet)', TYPE.QTY_DECIMAL, { defaultColumn: 'V' }),
    field('UOM', 'uom', 'uom', 'UoM', TYPE.TEXT, { maxLength: 20, defaultColumn: 'W' }),
    field('CURRENT_SUB', 'currentSub', 'current_sub', 'Current Sub', TYPE.TEXT, { maxLength: 50, defaultColumn: 'X' }),
    field('TRANSFER_ORG', 'transferOrg', 'transfer_org', 'Transfer Org.', TYPE.TEXT, { maxLength: 50, defaultColumn: 'Y' }),
    field('SHIPMENT_NUM', 'shipmentNum', 'shipment_num', 'Shipment Num.', TYPE.TEXT, { maxLength: 100, defaultColumn: 'Z' }),
    field('CREATED_BY', 'createdBy', 'created_by_wms', 'Created By', TYPE.TEXT, { maxLength: 100, defaultColumn: 'AA' })
]);

const IDENTITY_FIELDS = Object.freeze(FIELDS.filter((f) => f.identity));
const REQUIRED_KEYS = Object.freeze(FIELDS.filter((f) => f.required).map((f) => f.key));

// Kolom tabel wms_ledger yang diisi saat INSERT, urut sama dengan nilai yang dikirim ledgerStore
const INSERT_COLUMNS = Object.freeze([
    'row_hash',
    'dup_seq',
    'upload_id',
    'id_product',
    ...FIELDS.map((f) => f.column)
]);

/** Kolom bawaan format laporan RORCWMS06 terbaru: { KEY: 'B', ... } (huruf kolom Excel). */
const defaultColumnLetters = () => Object.fromEntries(FIELDS.map((f) => [f.key, f.defaultColumn]));

module.exports = {
    MAX_LEDGER_ROWS,
    IDENTITY_SEPARATOR,
    MAX_ERROR_ROWS_SHOWN,
    TYPE,
    MODE,
    SOURCE,
    FIELD_CHANGE,
    FIELDS,
    IDENTITY_FIELDS,
    REQUIRED_KEYS,
    INSERT_COLUMNS,
    defaultColumnLetters
};
