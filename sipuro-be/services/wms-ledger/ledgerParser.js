'use strict';

/**
 * Pembaca baris ledger dari baris Excel hasil readUploadSheet (utils/excelUploadReader).
 * Murni (tanpa database): mengubah sel menjadi baris ter-normalisasi lengkap dengan identityHash.
 *
 * Normalisasi dibuat ketat supaya baris yang sama dari dua tarikan berbeda menghasilkan hash yang sama:
 * teks dirapikan (spasi ganda jadi satu, tepi dipotong), tanggal-jam menjadi 'YYYY-MM-DD HH:mm:ss',
 * qty Primary bilangan bulat, qty Default/Pallet angka dengan paling banyak 4 desimal tanpa nol di belakang.
 *
 * Baris tanpa Trans Type (judul grup, SubTot, Grand Total) bukan baris data dan dilewati.
 * Baris data yang tanggal, qty, item, atau lot-nya tidak terbaca menghentikan seluruh proses dengan pesan
 * yang menyebut nomor baris Excel, supaya tidak ada baris yang tersimpan salah atau hilang diam-diam.
 */

const crypto = require('crypto');
const { BusinessError } = require('../../utils/businessError');
const { parseExcelDateTime, parseDateOnly, parseQuantity } = require('../../utils/excelUploadReader');
const {
    MAX_LEDGER_ROWS,
    IDENTITY_SEPARATOR,
    MAX_ERROR_ROWS_SHOWN,
    TYPE,
    FIELDS,
    IDENTITY_FIELDS,
    REQUIRED_KEYS
} = require('./ledgerRules');

const cleanText = (raw) => String(raw === undefined || raw === null ? '' : raw).replace(/\s+/g, ' ').trim();

const parseDecimal = (raw) => {
    if (raw === undefined || raw === null) return { value: 0, ok: true };
    if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw, ok: true } : { value: 0, ok: false };
    const text = String(raw).trim().replace(/,/g, '');
    if (text === '') return { value: 0, ok: true };
    if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return { value: 0, ok: false };
    return { value: Number(text), ok: true };
};

// 30, '30.0', '30.0000' -> '30'; 1.5 -> '1.5'
const formatDecimal = (value) => String(Number(value.toFixed(4)));

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** Hash identitas: semua kolom identitas (tanpa Status, Exp Date, Item Desc) dalam urutan FIELDS. */
const computeIdentityHash = (row) => sha256(IDENTITY_FIELDS.map((f) => String(row[f.prop])).join(IDENTITY_SEPARATOR));

/** Memeriksa bahwa kolom wajib sudah dipetakan; kunci opsional yang tidak dipetakan dianggap kosong. */
const assertColumnsMapped = (columns) => {
    const missing = REQUIRED_KEYS.filter((key) => !Number.isInteger(columns && columns[key]) || columns[key] < 0);
    if (missing.length > 0) {
        const labels = missing.map((key) => FIELDS.find((f) => f.key === key).label);
        throw new BusinessError(`The upload format is missing required ledger columns: ${labels.join(', ')}. Please complete it in Setting > Upload Format.`, 500);
    }
};

const readField = (f, raw) => {
    switch (f.type) {
        case TYPE.DATETIME: {
            const value = parseExcelDateTime(raw);
            return value ? { value } : { error: 'cannot be read as a date' };
        }
        case TYPE.DATE: {
            const text = cleanText(raw);
            if (text === '') return { value: '' };
            const value = parseDateOnly(raw);
            return value ? { value } : { error: 'cannot be read as a date' };
        }
        case TYPE.QTY_WHOLE: {
            const result = parseQuantity(raw);
            if (!result.isWhole) return { error: 'is not a whole number' };
            if (result.value < 0) return { error: 'is negative' };
            return { value: result.value };
        }
        case TYPE.QTY_DECIMAL: {
            const result = parseDecimal(raw);
            if (!result.ok) return { error: 'is not a number' };
            if (result.value < 0) return { error: 'is negative' };
            return { value: formatDecimal(result.value) };
        }
        default: {
            const value = cleanText(raw);
            if (f.maxLength && value.length > f.maxLength) return { error: `is longer than ${f.maxLength} characters` };
            return { value };
        }
    }
};

/**
 * @param {Array<{ cells: any[], excelRowNumber: number }>} sheetRows baris dari readUploadSheet
 * @param {object} columns { KEY: indeks kolom 0-based } (format.columns)
 * @returns {{ rows: object[], dataRowCount: number }}
 *   rows: tiap baris punya properti FIELDS (transDate, itemCode, ...), excelRowNumber, identityHash
 */
const parseLedgerRows = (sheetRows, columns) => {
    assertColumnsMapped(columns);

    const transTypeIndex = columns.TRANS_TYPE;
    const rows = [];
    const problems = [];

    for (const { cells, excelRowNumber } of sheetRows) {
        if (!cleanText(cells[transTypeIndex])) continue; // bukan baris data (judul grup, SubTot, Grand Total)

        const row = { excelRowNumber };
        const rowProblems = [];

        for (const f of FIELDS) {
            const index = columns[f.key];
            const raw = Number.isInteger(index) && index >= 0 ? cells[index] : undefined;
            const result = readField(f, raw);
            if (result.error) {
                rowProblems.push(`${f.label} ${result.error}`);
                continue;
            }
            row[f.prop] = result.value;
            if (f.required && f.type === TYPE.TEXT && result.value === '') {
                rowProblems.push(`${f.label} is empty`);
            }
        }

        if (rowProblems.length > 0) {
            problems.push({ excelRowNumber, text: rowProblems.join('; ') });
            continue;
        }

        row.status = row.status.toUpperCase();
        row.identityHash = computeIdentityHash(row);
        rows.push(row);
    }

    if (problems.length > 0) {
        const shown = problems.slice(0, MAX_ERROR_ROWS_SHOWN).map((p) => `row ${p.excelRowNumber}: ${p.text}`).join(' | ');
        const more = problems.length > MAX_ERROR_ROWS_SHOWN ? ` (and ${problems.length - MAX_ERROR_ROWS_SHOWN} more rows)` : '';
        throw new BusinessError(
            `${problems.length} data row(s) could not be read, so nothing was processed. Check the column mapping in Setting > Upload Format. ${shown}${more}`,
            422,
            { problemRowCount: problems.length, firstProblemRows: problems.slice(0, MAX_ERROR_ROWS_SHOWN) }
        );
    }

    if (rows.length > MAX_LEDGER_ROWS) {
        throw new BusinessError(
            `The file contains ${rows.length} data rows. The maximum allowed per ledger upload is ${MAX_LEDGER_ROWS} rows. Please split the file by period.`,
            422
        );
    }

    return { rows, dataRowCount: rows.length };
};

module.exports = { cleanText, computeIdentityHash, parseLedgerRows };
