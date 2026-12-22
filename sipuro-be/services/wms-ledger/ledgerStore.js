'use strict';

/**
 * Akses database ledger WMS06 (tabel wms_ledger, wms_ledger_changes, wms_ledger_uploads).
 * Fungsi menulis dipanggil di dalam transaksi ber-lock (utils/lockedTransaction); BEGIN/COMMIT diatur pemanggil.
 * Semua query berjenjang (chunk) agar `IN (?)` dan `VALUES ?` tidak terlalu besar.
 */

const { chunk } = require('../../utils/arrayUtils');
const { TYPE, FIELDS, INSERT_COLUMNS, FIELD_CHANGE } = require('./ledgerRules');

const READ_CHUNK = 500;
const WRITE_CHUNK = 500;

// Teks kosong disimpan sebagai NULL pada kolom opsional agar ruang tidak terbuang
const dbValue = (f, value) => {
    if (f.type === TYPE.DATE) return value === '' ? null : value;
    if (f.type === TYPE.TEXT && !f.required) return value === '' ? null : value;
    return value;
};

/** product_code -> id_product untuk semua produk terdaftar (aktif maupun tidak). */
const loadProductIdByCode = async (queryable) => {
    const [rows] = await queryable.query('SELECT id_product, product_code FROM products');
    return new Map(rows.map((r) => [r.product_code, r.id_product]));
};

/** Baris ledger tersimpan untuk sekumpulan identityHash: Map<hash, [{ id, dupSeq, status, expDate }]>. */
const loadStoredByHash = async (queryable, hashes) => {
    const result = new Map();
    for (const part of chunk([...new Set(hashes)], READ_CHUNK)) {
        const [rows] = await queryable.query(
            `SELECT id, row_hash, dup_seq, status, DATE_FORMAT(exp_date, '%Y-%m-%d') AS exp_date
             FROM wms_ledger
             WHERE row_hash IN (?)`,
            [part]
        );
        for (const r of rows) {
            if (!result.has(r.row_hash)) result.set(r.row_hash, []);
            result.get(r.row_hash).push({
                id: Number(r.id),
                dupSeq: Number(r.dup_seq),
                status: r.status || '',
                expDate: r.exp_date || ''
            });
        }
    }
    return result;
};

const insertUploadLog = async (connection, { fileName, processTimestamp, fileHash, mode, source, counts, userId }) => {
    const [result] = await connection.query(
        `INSERT INTO wms_ledger_uploads
         (file_name, process_timestamp, file_hash, mode, source, rows_in_file, rows_unregistered, rows_inserted, rows_same, rows_changed, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            fileName,
            processTimestamp,
            fileHash,
            mode,
            source,
            counts.rowsInFile,
            counts.rowsUnregistered,
            counts.rowsInserted,
            counts.rowsSame,
            counts.rowsChanged,
            userId
        ]
    );
    return result.insertId;
};

const insertNewRows = async (connection, uploadId, rows) => {
    for (const part of chunk(rows, WRITE_CHUNK)) {
        const values = part.map((row) => [
            row.identityHash,
            row.dupSeq,
            uploadId,
            row.idProduct,
            ...FIELDS.map((f) => dbValue(f, row[f.prop]))
        ]);
        await connection.query(`INSERT INTO wms_ledger (${INSERT_COLUMNS.join(', ')}) VALUES ?`, [values]);
    }
};

/**
 * Menimpa Status atau Exp Date baris yang sama dan mencatat nilai lama di wms_ledger_changes.
 * Pembaruan dikelompokkan per nilai baru sehingga jumlah query kecil walau barisnya ribuan.
 */
const applyChanges = async (connection, uploadId, changes) => {
    if (changes.length === 0) return;

    const groups = new Map();
    for (const c of changes) {
        const key = `${c.field}\u001f${c.newValue}`;
        if (!groups.has(key)) groups.set(key, { field: c.field, newValue: c.newValue, ids: [] });
        groups.get(key).ids.push(c.ledgerId);
    }

    for (const { field, newValue, ids } of groups.values()) {
        const column = field === FIELD_CHANGE.STATUS ? 'status' : 'exp_date';
        const value = newValue === '' ? null : newValue;
        for (const part of chunk(ids, WRITE_CHUNK)) {
            await connection.query(`UPDATE wms_ledger SET ${column} = ? WHERE id IN (?)`, [value, part]);
        }
    }

    for (const part of chunk(changes, WRITE_CHUNK)) {
        await connection.query(
            'INSERT INTO wms_ledger_changes (ledger_id, field_name, old_value, new_value, upload_id) VALUES ?',
            [part.map((c) => [c.ledgerId, c.field, c.oldValue === '' ? null : c.oldValue, c.newValue === '' ? null : c.newValue, uploadId])]
        );
    }
};

module.exports = { loadProductIdByCode, loadStoredByHash, insertUploadLog, insertNewRows, applyChanges };
