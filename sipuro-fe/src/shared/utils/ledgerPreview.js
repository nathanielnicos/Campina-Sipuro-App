// Fungsi murni untuk ledger stok WMS06 di layar preview upload (lot dan DO). Server mengirim blok `ledger` hanya bila
// ledger aktif; tanpa blok itu semua fungsi di sini tidak berpengaruh.

export const EXP_DATE_APPLY = 'apply';
export const EXP_DATE_SKIP = 'skip';

/** Ada perubahan Exp Date yang harus diputuskan pengguna (timpa atau pertahankan). */
export const needsExpDateChoice = (ledger) => Boolean(ledger) && Number(ledger.expDateChangeCount) > 0;

/** Pengguna wajib memilih lebih dulu bila ada perubahan Exp Date. */
export const isExpDateChoiceMissing = (ledger, choice) => (
    needsExpDateChoice(ledger) && choice !== EXP_DATE_APPLY && choice !== EXP_DATE_SKIP
);

/** Jumlah pembaruan ledger yang akan ditulis: perubahan Status selalu, perubahan Exp Date hanya bila dipilih timpa. */
export const ledgerUpdateCount = (ledger, choice) => {
    if (!ledger) return 0;
    return (Number(ledger.statusChangeCount) || 0) + (choice === EXP_DATE_APPLY ? (Number(ledger.expDateChangeCount) || 0) : 0);
};

/** Ledger punya sesuatu untuk disimpan (baris baru atau pembaruan). */
export const ledgerHasWork = (ledger, choice) => (
    Boolean(ledger) && ((Number(ledger.newCount) || 0) > 0 || ledgerUpdateCount(ledger, choice) > 0)
);

/** Kalimat tambahan pada dialog konfirmasi bila alokasi/DO ikut disimpan. */
export const describeLedgerSave = (ledger, choice) => (
    ledger ? ` The stock ledger will also get ${ledger.newCount} new row(s) and ${ledgerUpdateCount(ledger, choice)} update(s).` : ''
);

/** Dialog konfirmasi bila hanya ledger yang disimpan. */
export const describeLedgerOnlySave = (ledger, choice) => (
    `Nothing new to allocate. Save the stock ledger only: ${ledger ? ledger.newCount : 0} new row(s) and ${ledgerUpdateCount(ledger, choice)} update(s)?`
);
