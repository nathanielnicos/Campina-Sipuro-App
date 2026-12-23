import { useState, useEffect, useCallback, useRef } from 'react';
import { getStockItems, getStockLots } from '../api/stockApi';
import { useGlobalModal } from '../../../shared/context/ModalContext';

const SEARCH_DEBOUNCE_MS = 300;

export const useStock = () => {
    const { showAlert } = useGlobalModal();

    const [items, setItems] = useState([]);
    const [subs, setSubs] = useState([]);
    const [activeSubs, setActiveSubs] = useState([]);
    // Hanya mengatur tampilan kolom; tidak memuat ulang data
    const [showAllSubs, setShowAllSubs] = useState(false);
    const [dataUntil, setDataUntil] = useState(null);
    const [loading, setLoading] = useState(true);

    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [includeZero, setIncludeZero] = useState(false);
    const [allStatuses, setAllStatuses] = useState(false);

    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [totalPages, setTotalPages] = useState(1);
    const [totalItems, setTotalItems] = useState(0);

    // Lot per item dimuat saat baris dibuka: { [productId]: { loading, lots } }
    const [expanded, setExpanded] = useState({});

    const itemsRequestRef = useRef(0);
    const lotsRequestRef = useRef({});

    // Jeda ketik sebelum pencarian dikirim ke server
    useEffect(() => {
        const timer = setTimeout(() => {
            setSearch(searchInput.trim());
            setCurrentPage(1);
        }, SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [searchInput]);

    const fetchItems = useCallback(async () => {
        const requestId = ++itemsRequestRef.current;
        setLoading(true);
        try {
            const res = await getStockItems({ page: currentPage, limit: pageSize, search, includeZero, allStatuses });
            if (requestId !== itemsRequestRef.current) return;
            if (res.success) {
                setItems(res.data);
                setSubs(res.meta?.subs || []);
                setActiveSubs(res.meta?.activeSubs || res.meta?.subs || []);
                setDataUntil(res.meta?.dataUntil || null);
                setTotalPages(res.pagination?.totalPages || 1);
                setTotalItems(res.pagination?.totalItems || 0);
            }
        } catch (err) {
            if (requestId !== itemsRequestRef.current) return;
            console.error('Failed to load stock data:', err);
            showAlert({
                type: 'error',
                title: 'Error',
                message: err.response?.data?.message || 'Failed to load the stock data.'
            });
        } finally {
            if (requestId === itemsRequestRef.current) setLoading(false);
        }
    }, [currentPage, pageSize, search, includeZero, allStatuses, showAlert]);

    // Daftar berubah (halaman, pencarian, filter): lot yang terbuka dimuat ulang saat dibuka lagi
    useEffect(() => {
        setExpanded({});
        lotsRequestRef.current = {};
        fetchItems();
    }, [fetchItems]);

    const toggleItem = async (productId) => {
        if (expanded[productId]) {
            setExpanded((prev) => {
                const next = { ...prev };
                delete next[productId];
                return next;
            });
            return;
        }

        const requestId = (lotsRequestRef.current[productId] || 0) + 1;
        lotsRequestRef.current[productId] = requestId;
        setExpanded((prev) => ({ ...prev, [productId]: { loading: true, lots: [] } }));
        try {
            const res = await getStockLots(productId, { includeZero, allStatuses });
            if (lotsRequestRef.current[productId] !== requestId) return;
            setExpanded((prev) => (prev[productId] ? { ...prev, [productId]: { loading: false, lots: res.success ? res.data : [] } } : prev));
        } catch (err) {
            if (lotsRequestRef.current[productId] !== requestId) return;
            console.error('Failed to load lot stock:', err);
            setExpanded((prev) => {
                const next = { ...prev };
                delete next[productId];
                return next;
            });
            showAlert({
                type: 'error',
                title: 'Error',
                message: err.response?.data?.message || 'Failed to load the lot stock.'
            });
        }
    };

    const handleSearchChange = (e) => setSearchInput(e.target.value);

    const handleIncludeZeroChange = (e) => {
        setIncludeZero(e.target.checked);
        setCurrentPage(1);
    };

    const handleAllStatusesChange = (e) => {
        setAllStatuses(e.target.checked);
        setCurrentPage(1);
    };

    const handleShowAllSubsChange = (e) => setShowAllSubs(e.target.checked);

    const handleResetFilter = () => {
        setSearchInput('');
        setSearch('');
        setIncludeZero(false);
        setAllStatuses(false);
        setShowAllSubs(false);
        setCurrentPage(1);
    };

    const handlePageChange = (newPage) => {
        if (newPage >= 1 && newPage <= totalPages) setCurrentPage(newPage);
    };

    const handleLimitChange = (newLimit) => {
        setPageSize(newLimit);
        setCurrentPage(1);
    };

    return {
        items, subs: showAllSubs ? subs : subs.filter((s) => activeSubs.includes(s)), dataUntil, loading, expanded,
        searchInput, includeZero, allStatuses, showAllSubs,
        currentPage, pageSize, totalPages, totalItems,
        toggleItem, handleSearchChange, handleIncludeZeroChange, handleAllStatusesChange, handleShowAllSubsChange, handleResetFilter,
        handlePageChange, handleLimitChange
    };
};
