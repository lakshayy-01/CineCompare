import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { SelectedComparisonItem } from '../types/cinecompare';
import {
  MAX_COMPARE_ITEMS,
  sanitizePersistedCompareState,
} from '../utils/compareShare';
import { clampTicketQuantity } from '../utils/pricing';

const STORAGE_KEY = 'cinecompare.compare.v1';
const LIMIT_TOAST_DURATION_MS = 2600;

interface CompareContextValue {
  items: SelectedComparisonItem[];
  maxItems: number;
  ticketCount: number;
  setTicketCount: (qty: number) => void;
  droppedPersistedCount: number;
  clearDroppedNotice: () => void;
  isSelected: (key: string) => boolean;
  toggleItem: (item: SelectedComparisonItem) => { added: boolean; limitReached: boolean };
  replaceItems: (nextItems: SelectedComparisonItem[], nextTicketCount?: number) => void;
  removeItem: (key: string) => void;
  clearAll: () => void;
  activeSummaryItem: SelectedComparisonItem | null;
  openSummaryDrawer: (item: SelectedComparisonItem) => void;
  closeSummaryDrawer: () => void;
  isSearchOpen: boolean;
  openSearch: () => void;
  closeSearch: () => void;
  limitToast: boolean;
}

const CompareContext = createContext<CompareContextValue | undefined>(undefined);

function loadPersistedCompareState(): {
  items: SelectedComparisonItem[];
  ticketCount: number;
  droppedCount: number;
} {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { items: [], ticketCount: 1, droppedCount: 0 };
    const parsed = JSON.parse(raw) as unknown;
    const { state, droppedCount } = sanitizePersistedCompareState(parsed);
    return {
      items: state.items,
      ticketCount: state.ticketCount,
      droppedCount,
    };
  } catch {
    return { items: [], ticketCount: 1, droppedCount: 0 };
  }
}

export function CompareProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef<{
    items: SelectedComparisonItem[];
    ticketCount: number;
    droppedCount: number;
  } | null>(null);
  if (!initialRef.current) {
    initialRef.current = loadPersistedCompareState();
  }

  const [items, setItems] = useState<SelectedComparisonItem[]>(initialRef.current.items);
  const [ticketCount, setTicketCountState] = useState<number>(initialRef.current.ticketCount);
  const [droppedPersistedCount, setDroppedPersistedCount] = useState<number>(
    initialRef.current.droppedCount
  );
  const [activeSummaryItem, setActiveSummaryItem] = useState<SelectedComparisonItem | null>(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [limitToast, setLimitToast] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearToastTimer, [clearToastTimer]);

  // Persist comparison items and selected ticket count safely in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ items, ticketCount })
      );
    } catch {
      // Ignore storage quota or private-mode errors gracefully
    }
  }, [items, ticketCount]);

  const setTicketCount = useCallback((qty: number) => {
    setTicketCountState(clampTicketQuantity(qty));
  }, []);

  const replaceItems = useCallback(
    (nextItems: SelectedComparisonItem[], nextTicketCount?: number) => {
      const { state } = sanitizePersistedCompareState({
        items: nextItems,
        ticketCount: nextTicketCount ?? ticketCount,
      });
      setItems(state.items);
      if (nextTicketCount !== undefined) {
        setTicketCountState(state.ticketCount);
      }
      setDroppedPersistedCount(0);
    },
    [ticketCount]
  );

  const toggleItem = useCallback(
    (item: SelectedComparisonItem) => {
      const exists = items.some((existing) => existing.key === item.key);
      if (exists) {
        setItems((prev) => prev.filter((existing) => existing.key !== item.key));
        return { added: false, limitReached: false };
      }
      if (items.length >= MAX_COMPARE_ITEMS) {
        clearToastTimer();
        setLimitToast(true);
        toastTimerRef.current = window.setTimeout(() => {
          setLimitToast(false);
          toastTimerRef.current = null;
        }, LIMIT_TOAST_DURATION_MS);
        return { added: false, limitReached: true };
      }
      setItems((prev) => [...prev, item]);
      return { added: true, limitReached: false };
    },
    [items, clearToastTimer]
  );

  const value = useMemo<CompareContextValue>(
    () => ({
      items,
      maxItems: MAX_COMPARE_ITEMS,
      ticketCount,
      setTicketCount,
      droppedPersistedCount,
      clearDroppedNotice: () => setDroppedPersistedCount(0),
      isSelected: (key: string) => items.some((item) => item.key === key),
      toggleItem,
      replaceItems,
      removeItem: (key: string) => setItems((prev) => prev.filter((item) => item.key !== key)),
      clearAll: () => {
        setItems([]);
        setDroppedPersistedCount(0);
      },
      activeSummaryItem,
      openSummaryDrawer: (item: SelectedComparisonItem) => setActiveSummaryItem(item),
      closeSummaryDrawer: () => setActiveSummaryItem(null),
      isSearchOpen,
      openSearch: () => setIsSearchOpen(true),
      closeSearch: () => setIsSearchOpen(false),
      limitToast,
    }),
    [
      items,
      ticketCount,
      setTicketCount,
      droppedPersistedCount,
      toggleItem,
      replaceItems,
      activeSummaryItem,
      isSearchOpen,
      limitToast,
    ]
  );

  return <CompareContext.Provider value={value}>{children}</CompareContext.Provider>;
}

export function useCompare() {
  const ctx = useContext(CompareContext);
  if (!ctx) throw new Error('useCompare must be used within CompareProvider');
  return ctx;
}
