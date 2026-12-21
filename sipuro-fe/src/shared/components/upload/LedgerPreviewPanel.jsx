import { EXP_DATE_APPLY, EXP_DATE_SKIP, needsExpDateChoice } from '../../utils/ledgerPreview';
import { formatQty } from '../../utils/formatters';

// Ringkasan ledger stok WMS06 di preview upload (lot dan DO). Tidak menampilkan apa pun bila server tidak mengirim
// blok `ledger` (ledger belum diaktifkan). Semua baris file disimpan ke ledger, terlepas dari jenis transaksinya.
const boxStyle = { border: '1px solid #b6d4fe', backgroundColor: '#f0f6ff', color: '#052c65', padding: '10px 14px', borderRadius: '6px', marginBottom: '16px', fontSize: '13px' };
const chipStyle = (bg, color) => ({ display: 'inline-block', padding: '2px 10px', borderRadius: '12px', backgroundColor: bg, color, fontWeight: 'bold', marginRight: '8px', marginBottom: '4px' });
const cellStyle = { padding: '4px 8px', borderBottom: '1px solid #dee2e6', fontSize: '12px', textAlign: 'left' };

const FIELD_LABEL = { STATUS: 'Status', EXP_DATE: 'Exp Date' };

const LedgerPreviewPanel = ({ ledger = null, expDateChoice = '', onExpDateChoiceChange, disabled = false }) => {
    if (!ledger) return null;

    const {
        rowsInFile = 0, rowsUnregistered = 0, unregisteredItems = [], newCount = 0, sameCount = 0, changedCount = 0,
        statusChangeCount = 0, expDateChangeCount = 0, ledgerSurplus = 0, unregisteredTransTypes = [], sampleChanges = []
    } = ledger;
    const totalChanges = statusChangeCount + expDateChangeCount;
    const hiddenChanges = totalChanges - sampleChanges.length;

    return (
        <div style={boxStyle}>
            <div style={{ fontWeight: 'bold', marginBottom: '6px' }}>Stock ledger (all {rowsInFile} row(s) in the file)</div>
            <div style={{ marginBottom: '6px' }}>
                <span style={chipStyle('#d1e7dd', '#0f5132')}>New: {newCount}</span>
                <span style={chipStyle('#e2e3e5', '#41464b')}>Already stored: {sameCount}</span>
                <span style={chipStyle('#fff3cd', '#664d03')}>Changed: {changedCount}</span>
                {rowsUnregistered > 0 && <span style={chipStyle('#f8d7da', '#842029')}>Item not registered: {rowsUnregistered}</span>}
            </div>

            {newCount === 0 && changedCount === 0 && (
                <div style={{ marginBottom: '6px' }}>Nothing new for the ledger: every row of the registered items is already stored.</div>
            )}

            {rowsUnregistered > 0 && (
                <div style={{ marginBottom: '8px' }}>
                    {rowsUnregistered} row(s) belong to items that are not registered in SIPURO and are not saved to the ledger
                    {unregisteredItems.length > 0 && (
                        <>: {unregisteredItems.map((i) => `${i.itemCode} (${i.rowCount})`).join(', ')}</>
                    )}.
                </div>
            )}

            {unregisteredTransTypes.length > 0 && (
                <div style={{ backgroundColor: '#fff3cd', color: '#664d03', border: '1px solid #ffecb5', borderRadius: '4px', padding: '8px 10px', marginBottom: '8px' }}>
                    <strong>For your information:</strong> these Trans Types are not registered in Setting &gt; Upload Trans Types.
                    Their rows are saved to the ledger and change the stock of the lot, but they do not affect PO allocation.
                    Ask a superadmin to register a Trans Type if it should affect PO allocation.
                    <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                        {unregisteredTransTypes.map((t) => (
                            <li key={t.transType}>
                                &quot;{t.transType}&quot; - {t.rowCount} new row(s), in {formatQty(t.qtyIn)} / out {formatQty(t.qtyOut)} pcs
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {totalChanges > 0 && (
                <div style={{ marginBottom: '8px' }}>
                    <div style={{ marginBottom: '6px' }}>
                        {changedCount} stored row(s) differ from this file.
                        {statusChangeCount > 0 && ` ${statusChangeCount} Status change(s) will be updated automatically (the old value is kept in the history).`}
                    </div>

                    {needsExpDateChoice(ledger) && (
                        <fieldset style={{ border: '1px solid #ffecb5', backgroundColor: '#fff3cd', color: '#664d03', borderRadius: '4px', padding: '8px 10px', marginBottom: '8px' }} disabled={disabled}>
                            <legend style={{ fontSize: '13px', fontWeight: 'bold', padding: '0 6px' }}>
                                {expDateChangeCount} Exp Date change(s): choose before saving
                            </legend>
                            <label style={{ display: 'block', cursor: 'pointer', marginBottom: '4px' }}>
                                <input
                                    type="radio" name="ledger-exp-date" value={EXP_DATE_APPLY}
                                    checked={expDateChoice === EXP_DATE_APPLY}
                                    onChange={() => onExpDateChoiceChange && onExpDateChoiceChange(EXP_DATE_APPLY)}
                                />{' '}
                                Update the stored Exp Date with the date in this file
                            </label>
                            <label style={{ display: 'block', cursor: 'pointer' }}>
                                <input
                                    type="radio" name="ledger-exp-date" value={EXP_DATE_SKIP}
                                    checked={expDateChoice === EXP_DATE_SKIP}
                                    onChange={() => onExpDateChoiceChange && onExpDateChoiceChange(EXP_DATE_SKIP)}
                                />{' '}
                                Keep the stored Exp Date (the same difference will be shown again in the next upload)
                            </label>
                        </fieldset>
                    )}

                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', backgroundColor: '#fff' }}>
                            <thead>
                                <tr style={{ backgroundColor: '#f1f3f5' }}>
                                    <th style={cellStyle}>Changed</th>
                                    <th style={cellStyle}>Item</th>
                                    <th style={cellStyle}>Lot</th>
                                    <th style={cellStyle}>Trans Type</th>
                                    <th style={cellStyle}>Stored</th>
                                    <th style={cellStyle}>In this file</th>
                                </tr>
                            </thead>
                            <tbody>
                                {sampleChanges.map((c, index) => (
                                    <tr key={`${c.field}-${c.itemCode}-${c.lotNum}-${index}`}>
                                        <td style={cellStyle}>{FIELD_LABEL[c.field] || c.field}</td>
                                        <td style={cellStyle}>{c.itemCode}</td>
                                        <td style={cellStyle}>{c.lotNum}</td>
                                        <td style={cellStyle}>{c.transType}</td>
                                        <td style={cellStyle}>{c.oldValue || '-'}</td>
                                        <td style={cellStyle}>{c.newValue || '-'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {hiddenChanges > 0 && <div style={{ fontSize: '12px', marginTop: '4px' }}>and {hiddenChanges} more change(s).</div>}
                    </div>
                </div>
            )}

            {ledgerSurplus > 0 && (
                <div style={{ fontSize: '12px', color: '#495057' }}>
                    {ledgerSurplus} stored row(s) appear more often in the ledger than in this file. They are kept (nothing is deleted).
                </div>
            )}
        </div>
    );
};

export default LedgerPreviewPanel;
