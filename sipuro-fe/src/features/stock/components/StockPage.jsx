import { useStock } from '../hooks/useStock';
import PaginationControl from '../../../shared/components/common/PaginationControl';
import { formatQty } from '../../../shared/utils/formatters';
import { getStockColumns, sumColumn } from '../constants/stockColumns';

const cellStyle = { padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' };
const headStyle = { ...cellStyle, fontSize: '12px' };
const textCell = { padding: '8px 10px', whiteSpace: 'nowrap' };

// Angka stok; negatif ditandai merah, nol dibuat redup agar angka yang berarti mudah terlihat
const Qty = ({ value }) => (
    <span style={{ color: value < 0 ? '#dc3545' : value === 0 ? '#adb5bd' : 'inherit' }}>{formatQty(value)}</span>
);

// Judul kolom: nama yang mudah dibaca, kode sub inventory kecil di bawahnya (tampilan employee)
const ColumnHeader = ({ column }) => (
    <>
        <div>{column.label}</div>
        {column.code && <div style={{ fontSize: '10px', fontWeight: 'normal', color: '#6c757d' }}>{column.code}</div>}
    </>
);

const StockPage = ({ currentUser }) => {
    const {
        items, subs, dataUntil, loading, expanded,
        searchInput, includeZero, allStatuses, showAllSubs,
        currentPage, pageSize, totalPages, totalItems,
        toggleItem, handleSearchChange, handleIncludeZeroChange, handleAllStatusesChange, handleShowAllSubsChange, handleResetFilter,
        handlePageChange, handleLimitChange
    } = useStock();

    const columns = getStockColumns(subs, currentUser?.role === 'CUSTOMER');
    const columnCount = 2 + columns.length + 1;
    const filterActive = Boolean(searchInput) || includeZero || allStatuses || showAllSubs;

    return (
        <div style={{ fontFamily: 'sans-serif' }}>
            <div style={{
                backgroundColor: '#fff', padding: '16px', borderRadius: '8px', border: '1px solid #dee2e6',
                marginBottom: '20px', display: 'flex', gap: '16px', alignItems: 'flex-end', flexWrap: 'wrap'
            }}>
                <div style={{ minWidth: '240px' }}>
                    <label style={{ display: 'block', marginBottom: '4px', fontSize: '12px', fontWeight: 'bold' }}>
                        Search Code / Product Name
                    </label>
                    <input
                        type="text"
                        placeholder="Search product code or name..."
                        value={searchInput}
                        onChange={handleSearchChange}
                        style={{ width: '100%', padding: '7px 10px', borderRadius: '4px', border: '1px solid #ced4da', boxSizing: 'border-box', fontSize: '13px' }}
                    />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', paddingBottom: '8px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showAllSubs} onChange={handleShowAllSubsChange} />
                    Show all sub inventories
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', paddingBottom: '8px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={includeZero} onChange={handleIncludeZeroChange} />
                    Show items and lots with zero stock
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', paddingBottom: '8px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={allStatuses} onChange={handleAllStatusesChange} />
                    Show all statuses
                </label>
                {filterActive && (
                    <button
                        type="button"
                        onClick={handleResetFilter}
                        style={{ padding: '8px 12px', backgroundColor: '#dc3545', color: '#fff', border: '1px solid #dc3545', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold', fontSize: '13px' }}
                    >
                        Reset Filter
                    </button>
                )}
            </div>

            <div style={{ backgroundColor: '#fff', borderRadius: '8px', border: '1px solid #dee2e6', overflow: 'hidden' }}>
                <div style={{ overflowX: 'auto', opacity: loading ? 0.6 : 1, transition: 'opacity 0.15s' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                        <thead>
                            <tr style={{ backgroundColor: '#f8f9fa', borderBottom: '2px solid #dee2e6' }}>
                                <th style={{ padding: '10px', width: '32px' }} />
                                <th style={{ padding: '10px' }}>Item</th>
                                {columns.map((column) => (
                                    <th key={column.key} style={headStyle}><ColumnHeader column={column} /></th>
                                ))}
                                <th style={{ ...headStyle, borderLeft: '1px solid #dee2e6' }}>Total Stock</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.length === 0 ? (
                                <tr>
                                    <td colSpan={columnCount} style={{ padding: '15px', textAlign: 'center' }}>
                                        {loading ? 'Loading stock data...' : 'No stock data available'}
                                    </td>
                                </tr>
                            ) : (
                                items.map((item) => {
                                    const open = expanded[item.productId];
                                    return (
                                        <ItemRows key={item.productId} item={item} columns={columns} open={open} showStatus={allStatuses} columnCount={columnCount} onToggle={() => toggleItem(item.productId)} />
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>

                <PaginationControl
                    pagination={{ currentPage, totalPages, totalItems, limit: pageSize }}
                    onPageChange={handlePageChange}
                    onLimitChange={handleLimitChange}
                />
            </div>

            <div style={{ marginTop: '12px', fontSize: '12px', color: '#6c757d', lineHeight: 1.6 }}>
                <div>
                    Data up to the last uploaded transaction{dataUntil ? <strong>: {dataUntil}</strong> : '.'}
                </div>
                <div>
                    {allStatuses
                        ? "Quantities in Pcs, counting lots of all statuses. A lot's status is its latest status in WMS."
                        : 'Quantities in Pcs, counting only GOOD lots.'}
                </div>
            </div>
        </div>
    );
};

const ItemRows = ({ item, columns, open, showStatus, columnCount, onToggle }) => (
    <>
        <tr style={{ borderBottom: '1px solid #e9ecef', backgroundColor: open ? '#f8fbff' : '#fff' }}>
            <td style={{ padding: '8px 4px 8px 10px' }}>
                <button
                    type="button"
                    onClick={onToggle}
                    aria-expanded={Boolean(open)}
                    aria-label={`${open ? 'Hide' : 'Show'} lots of ${item.productCode}`}
                    style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: '12px', color: '#0d6efd', padding: 0 }}
                >
                    {open ? '\u25BE' : '\u25B8'}
                </button>
            </td>
            <td style={textCell}>
                <div style={{ fontWeight: 'bold' }}>{item.productCode}</div>
                <div style={{ fontSize: '12px', color: '#6c757d' }}>{item.productName}</div>
            </td>
            {columns.map((column) => (
                <td key={column.key} style={cellStyle}><Qty value={sumColumn(item.bySub, column)} /></td>
            ))}
            <td style={{ ...cellStyle, borderLeft: '1px solid #dee2e6', fontWeight: 'bold' }}><Qty value={item.total} /></td>
        </tr>
        {open && open.loading && (
            <tr><td colSpan={columnCount} style={{ padding: '10px 10px 10px 42px', color: '#6c757d' }}>Loading lots...</td></tr>
        )}
        {open && !open.loading && open.lots.length === 0 && (
            <tr><td colSpan={columnCount} style={{ padding: '10px 10px 10px 42px', color: '#6c757d' }}>No lots with stock.</td></tr>
        )}
        {open && !open.loading && open.lots.map((lot) => (
            <tr key={lot.lotNumber} style={{ borderBottom: '1px solid #f1f3f5', backgroundColor: '#fcfdff', fontSize: '12px' }}>
                <td />
                <td style={{ ...textCell, paddingLeft: '22px' }}>
                    <span style={{ fontWeight: 600 }}>{lot.lotNumber}</span>
                    {lot.expDate ? <span style={{ color: '#6c757d' }}> &middot; exp {lot.expDate}</span> : null}
                    {showStatus && lot.status ? <span style={{ color: '#6c757d' }}> &middot; {lot.status}</span> : null}
                </td>
                {columns.map((column) => (
                    <td key={column.key} style={cellStyle}><Qty value={sumColumn(lot.bySub, column)} /></td>
                ))}
                <td style={{ ...cellStyle, borderLeft: '1px solid #dee2e6' }}><Qty value={lot.total} /></td>
            </tr>
        ))}
    </>
);

export default StockPage;
