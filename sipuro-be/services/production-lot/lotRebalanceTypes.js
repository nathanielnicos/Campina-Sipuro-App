'use strict';

// Jenis transaksi pada riwayat alokasi untuk perubahan manual dan turunannya (satu sumber nama).
const MANUAL_ADJUSTMENT_TYPE = 'Manual Adjustment';
const REVERSAL_TYPE = 'Adjustment Reversal';
const SHIFT_TYPE = 'Allocation Shift';

// Status item PO setelah Force Close disetujui; hanya item berstatus ini yang boleh dibuka kembali lewat rebalance.
const REOPENABLE_DETAIL_STATUSES = Object.freeze(['Closed', 'Partially Closed']);

module.exports = { MANUAL_ADJUSTMENT_TYPE, REVERSAL_TYPE, SHIFT_TYPE, REOPENABLE_DETAIL_STATUSES };
