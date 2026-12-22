'use strict';

const { columnToIndex } = require('../../utils/excelColumns');
const { FIELDS, defaultColumnLetters } = require('../../services/wms-ledger/ledgerRules');

// Format bawaan: { KEY: indeks kolom 0-based }
const defaultColumns = () => Object.fromEntries(
    Object.entries(defaultColumnLetters()).map(([key, letters]) => [key, columnToIndex(letters)])
);

const BASE_VALUES = Object.freeze({
    TRANS_DATE: '08-Nov-2026 06:38:35',
    ITEM: 'FG-MC-00026',
    ITEM_DESC: 'PF COLES RED TAB CHOCOLATE MINI CONE 33 ML/72',
    DOC_SOURCE: 'BATCHF1M2600033',
    FROM_SUB: '',
    FROM_LOC: '',
    TO_SUB: '',
    TO_LOC: '---',
    TRANS_TYPE: 'WIP Completion',
    LOT_NUMBER: 'FM0-271107',
    STATUS: 'INSPECT',
    PALLET_NUM: '',
    MACHINE_NO: '',
    SUPPLIER_LOT_NO: '',
    EXP_DATE: '07-Nov-2027',
    QTY_IN: 33480,
    QTY_IN_DEFAULT: 0,
    QTY_IN_PALLET: 0,
    QTY_OUT: '',
    QTY_OUT_DEFAULT: 0,
    QTY_OUT_PALLET: 0,
    UOM: 'PAC',
    CURRENT_SUB: 'RKT-PRO-01',
    TRANSFER_ORG: '',
    SHIPMENT_NUM: '',
    CREATED_BY: '53667 - Dinda Lestari'
});

/** Satu baris sel Excel dari nilai per kunci (yang tidak disebut memakai BASE_VALUES). */
const makeCells = (overrides = {}, columns = defaultColumns()) => {
    const values = { ...BASE_VALUES, ...overrides };
    const cells = [];
    for (const f of FIELDS) cells[columns[f.key]] = values[f.key];
    return cells;
};

const makeSheetRows = (list, columns = defaultColumns(), startRow = 7) => list.map((overrides, i) => ({
    cells: makeCells(overrides, columns),
    excelRowNumber: startRow + i
}));

module.exports = { defaultColumns, BASE_VALUES, makeCells, makeSheetRows };
