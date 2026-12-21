import { useEffect, useRef, useState } from 'react';
import { formatQty } from '../../../../shared/utils/formatters';

const th = (extra = {}) => ({ padding: '8px 12px', textAlign: 'left', whiteSpace: 'nowrap', ...extra });
const td = (extra = {}) => ({ padding: '8px 12px', ...extra });
const sectionTitle = { margin: '16px 0 6px', fontSize: '13px', fontWeight: 600, color: '#212529' };
const tableStyle = { width: '100%', borderCollapse: 'collapse', fontSize: '13px' };
const headRow = { backgroundColor: '#f8f9fa', borderBottom: '2px solid #dee2e6' };

const StatusChange = ({ before, after }) => (
    before === after
        ? <span>{after}</span>
        : <span>{before} &rarr; <strong>{after}</strong></span>
);

const signed = (n) => (n > 0 ? `+${formatQty(n)}` : formatQty(n));

const optionLabel = (p) => `${p.product_code} - ${p.product_name || ''}`;
const MAX_OPTIONS = 100;

// Kotak pilihan produk yang bisa dicari: ketik sebagian kode/nama (beberapa kata, urutan bebas), panah atas/bawah + Enter, Esc menutup daftar.
// Daftar memakai posisi fixed agar tidak terpotong oleh area gulir modal.
const ProductCombobox = ({ id, products, value, onChange, disabled = false, loading = false }) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const [pos, setPos] = useState(null);
    const inputRef = useRef(null);
    const listRef = useRef(null);

    const selected = products.find((p) => String(p.id_product) === String(value));
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = products.filter((p) => {
        const label = optionLabel(p).toLowerCase();
        return terms.every((t) => label.includes(t));
    });
    const shown = matches.slice(0, MAX_OPTIONS);

    useEffect(() => {
        if (!open) return undefined;
        const closeOnResize = () => setOpen(false);
        window.addEventListener('resize', closeOnResize);
        return () => window.removeEventListener('resize', closeOnResize);
    }, [open]);

    useEffect(() => {
        if (!open || !listRef.current) return;
        const el = listRef.current.children[active];
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    }, [active, open]);

    const openList = () => {
        if (inputRef.current) {
            const r = inputRef.current.getBoundingClientRect();
            setPos({ top: r.bottom + 2, left: r.left, width: r.width });
        }
        setOpen(true);
    };
    const close = () => { setOpen(false); setQuery(''); setActive(0); };
    const choose = (p) => { onChange(String(p.id_product)); close(); };

    const handleKeyDown = (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) openList();
            else setActive((i) => Math.min(i + 1, Math.max(shown.length - 1, 0)));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
        } else if (e.key === 'Enter') {
            if (open) {
                e.preventDefault();
                if (shown[active]) choose(shown[active]);
            }
        } else if (e.key === 'Escape' && open) {
            e.stopPropagation(); // Esc menutup daftar dulu, bukan modal
            close();
        }
    };

    const placeholder = open && selected ? optionLabel(selected) : (loading ? 'Loading products...' : 'Search product code or name');

    return (
        <>
            <input
                id={id} ref={inputRef} type="text" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
                autoComplete="off" disabled={disabled || loading}
                value={open ? query : (selected ? optionLabel(selected) : '')}
                placeholder={placeholder}
                onFocus={openList}
                onChange={(e) => { setQuery(e.target.value); setActive(0); if (!open) openList(); }}
                onKeyDown={handleKeyDown}
                onBlur={close}
                style={{ width: '320px', padding: '6px 8px', border: '1px solid #ced4da', borderRadius: '4px', fontSize: '13px' }}
            />
            {open && pos && (
                <div style={{
                    position: 'fixed', top: pos.top, left: pos.left, width: pos.width, zIndex: 1100,
                    backgroundColor: '#fff', border: '1px solid #ced4da', borderRadius: '4px', boxShadow: '0 4px 12px rgba(0,0,0,0.15)'
                }}>
                    <div id={`${id}-list`} role="listbox" ref={listRef} style={{ maxHeight: '240px', overflowY: 'auto' }}>
                        {shown.map((p, i) => (
                            <div
                                key={p.id_product} role="option" aria-selected={String(p.id_product) === String(value)}
                                onMouseDown={(e) => { e.preventDefault(); choose(p); }}
                                onMouseEnter={() => setActive(i)}
                                style={{
                                    padding: '6px 10px', fontSize: '13px', cursor: 'pointer',
                                    backgroundColor: i === active ? '#e7f1ff' : '#fff',
                                    fontWeight: String(p.id_product) === String(value) ? 600 : 400
                                }}
                            >
                                {optionLabel(p)}
                            </div>
                        ))}
                    </div>
                    {shown.length === 0 && (
                        <div style={{ padding: '8px 10px', fontSize: '12px', color: '#6c757d' }}>No product matches "{query.trim()}".</div>
                    )}
                    {matches.length > shown.length && (
                        <div style={{ padding: '6px 10px', fontSize: '12px', color: '#6c757d', borderTop: '1px solid #e9ecef' }}>
                            Showing {shown.length} of {matches.length}. Keep typing to narrow the list.
                        </div>
                    )}
                </div>
            )}
        </>
    );
};

const RebalanceAllocationModal = ({
    isOpen, onClose, products = [], productId, onProductChange, startDate = '', onStartDateChange, excludedPoIds = [], onTogglePo, reopenPoIds = [], onToggleReopen, previewStale = false, preview, reason, onReasonChange, reasonMaxLength = 50,
    error = '', loadingProducts = false, previewing = false, saving = false, onPreview, onCommit
}) => {
    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && isOpen) onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const busy = previewing || saving;
    const canPreview = Boolean(productId) && Boolean(startDate) && !busy;
    const canCommit = Boolean(preview && preview.canApply) && !previewStale && reason.trim().length > 0 && !busy;
    // Hasil pratinjau lama disembunyikan selama pilihan PO berubah (basi); pilihan PO dan cakupan tetap tampil
    const fresh = previewStale ? null : preview;

    return (
        <div style={{
            position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
            backgroundColor: 'rgba(0, 0, 0, 0.5)', zIndex: 1050,
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
        }}>
            <div style={{
                backgroundColor: '#fff', borderRadius: '8px', width: '100%', maxWidth: '1000px', maxHeight: '90vh',
                display: 'flex', flexDirection: 'column', boxShadow: '0 4px 12px rgba(0,0,0,0.15)', overflow: 'hidden', position: 'relative'
            }}>
                <div style={{ padding: '16px 48px 16px 20px', borderBottom: '1px solid #dee2e6', backgroundColor: '#f8f9fa' }}>
                    <h5 style={{ margin: 0, fontSize: '16px', fontWeight: 600, color: '#212529' }}>Rebalance Allocation</h5>
                    <div style={{ fontSize: '12px', color: '#6c757d', marginTop: '2px' }}>
                        Fills older PO items first by moving later lot allocations forward. Only lots completed on or after the start date are recalculated; lot and batch totals do not change. Closed (Force Closed) PO items can be reopened to receive allocation again. Nothing is saved before you apply.
                    </div>
                </div>

                <button
                    type="button" onClick={onClose} title="Close Modal" disabled={saving}
                    style={{ position: 'absolute', top: '12px', right: '16px', border: 'none', background: 'transparent', fontSize: '24px', fontWeight: 'bold', cursor: 'pointer', color: '#6c757d', lineHeight: 1, padding: '4px 8px', zIndex: 10 }}
                >
                    &times;
                </button>

                <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <label htmlFor="rebalance-product" style={{ fontSize: '13px', fontWeight: 600 }}>Product</label>
                        <ProductCombobox
                            id="rebalance-product" products={products} value={productId}
                            onChange={onProductChange} disabled={busy} loading={loadingProducts}
                        />
                        <label htmlFor="rebalance-start-date" style={{ fontSize: '13px', fontWeight: 600 }}>Start date</label>
                        <input
                            id="rebalance-start-date" type="date" value={startDate} disabled={busy}
                            onChange={(e) => onStartDateChange(e.target.value)}
                            style={{ padding: '6px 8px', border: '1px solid #ced4da', borderRadius: '4px', fontSize: '13px' }}
                        />
                        <button
                            type="button" onClick={onPreview} disabled={!canPreview}
                            style={{ padding: '6px 14px', border: 'none', borderRadius: '4px', fontSize: '13px', fontWeight: 600, color: '#fff', backgroundColor: canPreview ? '#0d6efd' : '#9ec5fe', cursor: canPreview ? 'pointer' : 'not-allowed' }}
                        >
                            {previewing ? 'Calculating...' : 'Preview'}
                        </button>
                    </div>
                    <div style={{ fontSize: '12px', color: '#6c757d', marginTop: '4px' }}>
                        Products with the same code mapping (old and new code) are rebalanced together. Pick a start date: lots completed before it are left untouched, but their allocations still count against PO quantities.
                    </div>

                    {error && <div style={{ color: '#dc3545', marginTop: '12px', fontSize: '13px' }}>{error}</div>}

                    {preview && preview.scope && (
                        <div style={{ marginTop: '8px', fontSize: '12px', color: '#6c757d' }}>
                            Lots completed on or after {preview.scope.startDate}: {preview.scope.lotCount} recalculated, {preview.scope.skippedLotCount} left untouched.
                        </div>
                    )}

                    {preview && preview.poOptions && preview.poOptions.length > 0 && (
                        <>
                            <h6 style={sectionTitle}>Exclude PO items (optional)</h6>
                            <div style={{ fontSize: '12px', color: '#6c757d', marginBottom: '6px' }}>
                                Tick PO items that must not receive allocation, e.g. an old PO that should have been closed. Their allocations (lots in range only) are released and re-placed on other PO items. Press Preview again after changing the selection, then Force Close those PO items.
                            </div>
                            <div style={{ maxHeight: '160px', overflowY: 'auto', border: '1px solid #dee2e6', borderRadius: '4px' }}>
                                <table style={tableStyle}>
                                    <thead><tr style={headRow}>
                                        <th style={th()}>Exclude</th><th style={th()}>PO</th><th style={th()}>Product</th><th style={th()}>PO Date</th>
                                        <th style={th({ textAlign: 'right' })}>Fulfilled / PO Qty</th><th style={th({ textAlign: 'right' })}>Allocated (lots in range)</th>
                                    </tr></thead>
                                    <tbody>
                                        {preview.poOptions.map((o) => (
                                            <tr key={o.poDetailId} style={{ borderBottom: '1px solid #e9ecef' }}>
                                                <td style={td()}>
                                                    <input
                                                        type="checkbox" aria-label={`Exclude ${o.poNumber}`} disabled={busy}
                                                        checked={excludedPoIds.includes(o.poDetailId)} onChange={() => onTogglePo(o.poDetailId)}
                                                    />
                                                </td>
                                                <td style={td()}>{o.poNumber}</td><td style={td()}>{o.productCode}</td>
                                                <td style={td({ whiteSpace: 'nowrap' })}>{o.createdAt ? String(o.createdAt).slice(0, 10) : '-'}</td>
                                                <td style={td({ textAlign: 'right', whiteSpace: 'nowrap' })}>{formatQty(o.fulfilledQty)} / {formatQty(o.baseQty)}</td>
                                                <td style={td({ textAlign: 'right' })}>{formatQty(o.scopeAllocatedQty)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {previewStale && (
                                <div style={{ marginTop: '6px', fontSize: '12px', color: '#842029' }}>
                                    The selection changed. Press Preview again before applying.
                                </div>
                            )}
                        </>
                    )}

                    {preview && preview.reopenOptions && preview.reopenOptions.length > 0 && (
                        <>
                            <h6 style={sectionTitle}>Reopen closed PO items (optional)</h6>
                            <div style={{ fontSize: '12px', color: '#6c757d', marginBottom: '6px' }}>
                                Tick closed PO items that must receive allocation again, e.g. after the manual records were corrected. Their Force Close is cancelled: the item becomes Active and follows the normal fulfilled status again, so Force Close it manually if it must stay closed while unfilled. Press Preview again after changing the selection.
                            </div>
                            <div style={{ maxHeight: '160px', overflowY: 'auto', border: '1px solid #dee2e6', borderRadius: '4px' }}>
                                <table style={tableStyle}>
                                    <thead><tr style={headRow}>
                                        <th style={th()}>Reopen</th><th style={th()}>PO</th><th style={th()}>Product</th><th style={th()}>PO Date</th><th style={th()}>Status</th>
                                        <th style={th({ textAlign: 'right' })}>Fulfilled / PO Qty</th><th style={th({ textAlign: 'right' })}>Unfilled</th><th style={th({ textAlign: 'right' })}>Force Closed Qty</th>
                                    </tr></thead>
                                    <tbody>
                                        {preview.reopenOptions.map((o) => (
                                            <tr key={o.poDetailId} style={{ borderBottom: '1px solid #e9ecef' }}>
                                                <td style={td()}>
                                                    <input
                                                        type="checkbox" aria-label={`Reopen ${o.poNumber}`} disabled={busy}
                                                        checked={reopenPoIds.includes(o.poDetailId)} onChange={() => onToggleReopen(o.poDetailId)}
                                                    />
                                                </td>
                                                <td style={td()}>{o.poNumber}</td><td style={td()}>{o.productCode}</td>
                                                <td style={td({ whiteSpace: 'nowrap' })}>{o.createdAt ? String(o.createdAt).slice(0, 10) : '-'}</td>
                                                <td style={td({ whiteSpace: 'nowrap' })}>{o.itemStatus}</td>
                                                <td style={td({ textAlign: 'right', whiteSpace: 'nowrap' })}>{formatQty(o.fulfilledQty)} / {formatQty(o.baseQty)}</td>
                                                <td style={td({ textAlign: 'right' })}>{formatQty(o.gapQty)}</td>
                                                <td style={td({ textAlign: 'right' })}>{formatQty(o.forceClosedQty)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {previewStale && !(preview.poOptions && preview.poOptions.length > 0) && (
                                <div style={{ marginTop: '6px', fontSize: '12px', color: '#842029' }}>
                                    The selection changed. Press Preview again before applying.
                                </div>
                            )}
                        </>
                    )}

                    {fresh && fresh.blockers.length > 0 && (
                        <div style={{ marginTop: '12px', padding: '10px 12px', backgroundColor: '#f8d7da', color: '#842029', borderRadius: '4px', fontSize: '13px' }}>
                            <strong>Cannot rebalance:</strong>
                            <ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>
                                {preview.blockers.map((b) => <li key={b}>{b}</li>)}
                            </ul>
                        </div>
                    )}

                    {fresh && fresh.noChange && (
                        <div style={{ marginTop: '12px', padding: '10px 12px', backgroundColor: '#d1e7dd', color: '#0f5132', borderRadius: '4px', fontSize: '13px' }}>
                            The allocation is already in order. Nothing needs to be moved.
                        </div>
                    )}

                    {fresh && fresh.blockers.length === 0 && fresh.reversals.length > 0 && (
                        <>
                            <h6 style={sectionTitle}>Manual edits that will be reversed ({preview.reversals.length})</h6>
                            <div style={{ fontSize: '12px', color: '#6c757d', marginBottom: '6px' }}>
                                Each manual quantity edit is cancelled with an opposite record (history is kept).
                            </div>
                            <table style={tableStyle}>
                                <thead><tr style={headRow}>
                                    <th style={th()}>PO</th><th style={th()}>Lot</th><th style={th()}>Batch</th>
                                    <th style={th({ textAlign: 'right' })}>Manual Edit</th><th style={th({ textAlign: 'right' })}>Qty Change</th>
                                </tr></thead>
                                <tbody>
                                    {preview.reversals.map((r) => (
                                        <tr key={r.allocationId} style={{ borderBottom: '1px solid #e9ecef' }}>
                                            <td style={td()}>{r.poNumber}</td><td style={td()}>{r.lotNumber}</td><td style={td()}>{r.batchNumber}</td>
                                            <td style={td({ textAlign: 'right' })}>{signed(r.manualDelta)}</td>
                                            <td style={td({ textAlign: 'right', whiteSpace: 'nowrap' })}>{formatQty(r.from)} &rarr; <strong>{formatQty(r.to)}</strong></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>
                    )}

                    {fresh && fresh.blockers.length === 0 && fresh.poSummary.length > 0 && (
                        <>
                            <h6 style={sectionTitle}>PO items affected ({preview.poSummary.length})</h6>
                            <table style={tableStyle}>
                                <thead><tr style={headRow}>
                                    <th style={th()}>PO</th><th style={th()}>Product</th>
                                    <th style={th({ textAlign: 'right' })}>PO Qty</th>
                                    <th style={th({ textAlign: 'right' })}>Fulfilled Qty</th><th style={th()}>Status</th>
                                </tr></thead>
                                <tbody>
                                    {preview.poSummary.map((p) => (
                                        <tr key={p.poDetailId} style={{ borderBottom: '1px solid #e9ecef' }}>
                                            <td style={td()}>{p.poNumber}{p.excluded ? ' (excluded)' : ''}{p.reopened ? ' (reopened)' : ''}</td><td style={td()}>{p.productCode}</td>
                                            <td style={td({ textAlign: 'right' })}>{formatQty(p.baseQty)}</td>
                                            <td style={td({ textAlign: 'right', whiteSpace: 'nowrap' })}>{formatQty(p.fulfilledBefore)} &rarr; <strong>{formatQty(p.fulfilledAfter)}</strong></td>
                                            <td style={td({ whiteSpace: 'nowrap' })}>
                                                <StatusChange before={p.statusBefore} after={p.statusAfter} />
                                                {p.reopened && <div style={{ fontSize: '11px', color: '#6c757d' }}>Item: <StatusChange before={p.itemStatusBefore} after={p.itemStatusAfter} /></div>}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>
                    )}

                    {fresh && fresh.blockers.length === 0 && fresh.changes.length > 0 && (
                        <>
                            <h6 style={sectionTitle}>Allocation changes ({preview.changes.length})</h6>
                            <table style={tableStyle}>
                                <thead><tr style={headRow}>
                                    <th style={th()}>Lot</th><th style={th()}>Batch</th><th style={th()}>PO</th>
                                    <th style={th({ textAlign: 'right' })}>Allocated Qty</th><th style={th({ textAlign: 'right' })}>Change</th>
                                </tr></thead>
                                <tbody>
                                    {preview.changes.map((c) => (
                                        <tr key={`${c.poDetailId}_${c.lotId}_${c.batchId}`} style={{ borderBottom: '1px solid #e9ecef' }}>
                                            <td style={td()}>{c.lotNumber}</td><td style={td()}>{c.batchNumber}</td><td style={td()}>{c.poNumber}</td>
                                            <td style={td({ textAlign: 'right', whiteSpace: 'nowrap' })}>{formatQty(c.currentQty)} &rarr; <strong>{formatQty(c.finalQty)}</strong></td>
                                            <td style={td({ textAlign: 'right', color: c.finalQty >= c.currentQty ? '#0f5132' : '#842029' })}>{signed(c.finalQty - c.currentQty)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>
                    )}
                </div>

                <div style={{ padding: '12px 20px', borderTop: '1px solid #dee2e6', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                        type="text" value={reason} maxLength={reasonMaxLength} disabled={!preview || !preview.canApply || previewStale || busy}
                        onChange={(e) => onReasonChange(e.target.value)}
                        placeholder={`Reason (required, max ${reasonMaxLength} characters)`}
                        style={{ flex: 1, minWidth: '240px', padding: '6px 8px', border: '1px solid #ced4da', borderRadius: '4px', fontSize: '13px' }}
                    />
                    <button type="button" onClick={onClose} disabled={saving}
                        style={{ padding: '6px 14px', border: '1px solid #ced4da', borderRadius: '4px', backgroundColor: '#fff', fontSize: '13px', cursor: saving ? 'not-allowed' : 'pointer' }}>
                        Cancel
                    </button>
                    <button type="button" onClick={onCommit} disabled={!canCommit}
                        style={{ padding: '6px 14px', border: 'none', borderRadius: '4px', fontSize: '13px', fontWeight: 600, color: '#fff', backgroundColor: canCommit ? '#198754' : '#a3cfbb', cursor: canCommit ? 'pointer' : 'not-allowed' }}>
                        {saving ? 'Saving...' : 'Apply Rebalance'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RebalanceAllocationModal;
