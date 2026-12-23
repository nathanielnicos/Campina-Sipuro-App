// Nama tampilan tiap sub inventory (kode sama dengan kolom Current Sub di WMS)
export const SUB_LABELS = Object.freeze({
    'RKT-PRO-01': 'Production',
    'RKT-WHS-01': 'Main Warehouse',
    'RKT-VDR-01': 'Vendor Warehouse',
    'RKT-STG-01': 'Shipping Staging',
    'RKT-WHR-01': 'Returns',
    'RKT-QRT-01': 'Quarantine',
    'RKT-LAB-01': 'QC Lab',
    'RKT-RWK-01': 'Rework',
    'RKT-SCR-01': 'Scrap',
    'RKT-RND-01': 'R&D',
    'RKT-PRD-01': 'Other'
});

// null bila kode belum punya nama: kolom menampilkan kodenya saja
export const getSubLabel = (code) => SUB_LABELS[code] || null;
