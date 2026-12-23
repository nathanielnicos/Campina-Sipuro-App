import { getSubLabel } from './subLabels';

// Pengelompokan kolom untuk tampilan customer (hanya di frontend). Ubah di sini bila kelompoknya berganti:
// urutan di bawah = urutan kolom, `subs` = kode sub inventory yang dijumlahkan.
const CUSTOMER_GROUPS = Object.freeze([
    { label: 'Production', subs: ['RKT-PRO-01', 'RKT-PRD-01'] },
    { label: 'Warehouse', subs: ['RKT-WHS-01', 'RKT-STG-01'] },
    { label: 'Vendor Warehouse', subs: ['RKT-VDR-01'] },
    { label: 'Returns', subs: ['RKT-WHR-01'] },
    { label: 'Quality Check', subs: ['RKT-QRT-01', 'RKT-LAB-01', 'RKT-RND-01'] },
    { label: 'Rework & Scrap', subs: ['RKT-RWK-01', 'RKT-SCR-01'] }
]);

// Sub yang belum masuk kelompok mana pun tetap dijumlahkan di sini agar kolom-kolomnya cocok dengan Total Stock
const OTHER_LABEL = 'Others';

/**
 * Kolom tabel stok dari daftar sub yang tampil: [{ key, label, code, subs }].
 * Employee: satu kolom per sub. Customer: satu kolom per kelompok yang punya minimal satu sub tampil, tanpa kode.
 */
export const getStockColumns = (subs, isCustomer) => {
    if (!isCustomer) {
        return subs.map((sub) => {
            const label = getSubLabel(sub);
            return { key: sub, label: label || sub, code: label ? sub : null, subs: [sub] };
        });
    }

    const columns = CUSTOMER_GROUPS
        .map((group) => ({ key: group.label, label: group.label, code: null, subs: group.subs.filter((s) => subs.includes(s)) }))
        .filter((column) => column.subs.length > 0);
    const others = subs.filter((s) => !CUSTOMER_GROUPS.some((g) => g.subs.includes(s)));
    if (others.length > 0) columns.push({ key: OTHER_LABEL, label: OTHER_LABEL, code: null, subs: others });
    return columns;
};

export const sumColumn = (bySub, column) => column.subs.reduce((total, sub) => total + (bySub[sub] || 0), 0);
