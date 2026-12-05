import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { User } from '@supabase/supabase-js';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  clearUserDatabase,
  type EvannFinanceDB,
  getDatabaseForUser,
  getSetting,
  setActiveDatabaseUser,
  setSetting,
} from '../db/database';
import { getCurrentLocalYearMonth } from '../lib/dates';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import { createSupabaseSyncAdapter, runSync, type SyncRunResult } from '../lib/sync';
import type {
  CodmAccount,
  Expense,
  NavTab,
  OtherIncome,
  SyncConflict,
  ThemeMode,
} from '../types/finance';

export type AccountsFilter = 'all' | 'unsold' | 'sold' | 'resold';

export type ModalState =
  | null
  | { type: 'buy_account' }
  | { type: 'resell_account' }
  | { type: 'add_expense' }
  | { type: 'add_income' }
  | { type: 'sell_account'; account: CodmAccount }
  | { type: 'edit_account'; account: CodmAccount }
  | { type: 'edit_expense'; expense: Expense }
  | { type: 'edit_income'; income: OtherIncome }
  | { type: 'settings' };

interface FinanceContextValue {
  activeDb: EvannFinanceDB;
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
  syncConflicts: SyncConflict[];
  pendingSyncCount: number;

  theme: ThemeMode;
  toggleTheme: () => void;

  activeTab: NavTab;
  setActiveTab: (tab: NavTab) => void;
  accountsFilter: AccountsFilter;
  setAccountsFilter: (filter: AccountsFilter) => void;
  openUnsoldAccounts: () => void;

  selectedYear: number;
  selectedMonth: number;
  setSelectedPeriod: (year: number, month: number) => void;
  jumpToCurrentMonth: () => void;

  modal: ModalState;
  setModal: (modal: ModalState) => void;
  hasUnsavedChanges: boolean;
  setHasUnsavedChanges: (dirty: boolean) => void;

  supabaseConfigured: boolean;
  user: User | null;
  isOnline: boolean;
  syncing: boolean;
  lastSyncedAt: string | null;
  syncError: string | null;
  lastSyncResult: SyncRunResult | null;
  syncNow: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const FinanceContext = createContext<FinanceContextValue | null>(null);

const THEME_STORAGE_KEY = 'evann_finance_theme';

function readInitialTheme(): ThemeMode {
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  }
  return 'dark';
}

export function FinanceProvider({ children }: { children: React.ReactNode }) {
  const initialPeriod = useMemo(() => getCurrentLocalYearMonth(), []);
  const [selectedYear, setSelectedYear] = useState(initialPeriod.year);
  const [selectedMonth, setSelectedMonth] = useState(initialPeriod.month);
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [accountsFilter, setAccountsFilter] = useState<AccountsFilter>('all');
  const [modal, setModalState] = useState<ModalState>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const supabaseConfigured = isSupabaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncResult, setLastSyncResult] = useState<SyncRunResult | null>(null);
  const syncInFlightRef = useRef(false);
  const lastAutoSyncedUserRef = useRef<string | null>(null);
  const pendingSyncCountRef = useRef(0);
  const syncBlockedPendingRef = useRef<number | null>(null);

  // Strictly isolate IndexedDB per authenticated user ID (or local-only scope when signed out)
  const activeDb = useMemo(() => setActiveDatabaseUser(user?.id ?? null), [user?.id]);

  const rawAccounts = useLiveQuery(() => activeDb.accounts.toArray(), [activeDb], []);
  const rawExpenses = useLiveQuery(() => activeDb.expenses.toArray(), [activeDb], []);
  const rawIncomes = useLiveQuery(() => activeDb.otherIncomes.toArray(), [activeDb], []);
  const syncConflicts = useLiveQuery(
    () => activeDb.syncConflicts.toArray(),
    [activeDb],
    [],
  );

  const accounts = useMemo(
    () =>
      rawAccounts
        .filter((a) => !a.deletedAt)
        .map((a) => ({ ...a, tradeType: a.tradeType ?? 'purchased' }))
        .sort((a, b) => new Date(b.purchasedAt).getTime() - new Date(a.purchasedAt).getTime()),
    [rawAccounts],
  );

  const expenses = useMemo(
    () =>
      rawExpenses
        .filter((e) => !e.deletedAt)
        .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime()),
    [rawExpenses],
  );

  const otherIncomes = useMemo(
    () =>
      rawIncomes
        .filter((i) => !i.deletedAt)
        .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime()),
    [rawIncomes],
  );

  const pendingSyncCount = useMemo(() => {
    const countPending = <T extends { syncStatus: string }>(arr: T[]) =>
      arr.filter((r) => r.syncStatus === 'pending').length;
    return countPending(rawAccounts) + countPending(rawExpenses) + countPending(rawIncomes);
  }, [rawAccounts, rawExpenses, rawIncomes]);

  useEffect(() => {
    pendingSyncCountRef.current = pendingSyncCount;
  }, [pendingSyncCount]);

  // Apply theme attribute & PWA status bar theme-color
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#090d16' : '#f8fafc');
    }
    void setSetting('theme', theme, activeDb).catch(() => {});
  }, [theme, activeDb]);

  // Hydrate lastSyncedAt for the active user/local scope
  useEffect(() => {
    setLastSyncedAt(null);
    setSyncError(null);
    void getSetting('lastSyncedAt', activeDb).then((val) => {
      setLastSyncedAt(val);
    });
  }, [activeDb]);

  // Online / offline listeners
  useEffect(() => {
    const onOnline = () => {
      syncBlockedPendingRef.current = null;
      setIsOnline(true);
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Supabase auth session listener (only when configured)
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;

    void client.auth.getSession().then(({ data }) => {
      const nextUser = data.session?.user ?? null;
      setActiveDatabaseUser(nextUser?.id ?? null);
      setUser(nextUser);
    });

    const { data: subscription } = client.auth.onAuthStateChange((_event, session) => {
      const nextUser = session?.user ?? null;
      setActiveDatabaseUser(nextUser?.id ?? null);
      setUser(nextUser);
      if (!nextUser) {
        lastAutoSyncedUserRef.current = null;
      }
    });

    return () => {
      subscription.subscription.unsubscribe();
    };
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setSelectedPeriod = useCallback((year: number, month: number) => {
    setSelectedYear(year);
    setSelectedMonth(month);
  }, []);

  const jumpToCurrentMonth = useCallback(() => {
    const cur = getCurrentLocalYearMonth();
    setSelectedYear(cur.year);
    setSelectedMonth(cur.month);
  }, []);

  const openUnsoldAccounts = useCallback(() => {
    setAccountsFilter('unsold');
    setActiveTab('accounts');
  }, []);

  const setModal = useCallback((next: ModalState) => {
    setModalState(next);
    if (next === null) {
      setHasUnsavedChanges(false);
    }
  }, []);

  const syncNow = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client || !user) {
      setSyncError('Sign in to Supabase first to sync with the cloud.');
      return;
    }
    if (!isOnline) {
      setSyncError('You are currently offline. Changes are saved locally.');
      return;
    }
    if (syncInFlightRef.current) {
      return;
    }

    syncInFlightRef.current = true;
    setSyncing(true);
    setSyncError(null);
    try {
      const targetDb = setActiveDatabaseUser(user.id);
      const adapter = createSupabaseSyncAdapter(client);
      const result = await runSync(user.id, adapter, targetDb);
      syncBlockedPendingRef.current = null;
      setLastSyncResult(result);
      setLastSyncedAt(result.syncedAt);
      await setSetting('lastSyncedAt', result.syncedAt, targetDb);
    } catch (err) {
      syncBlockedPendingRef.current = pendingSyncCountRef.current;
      setSyncError(err instanceof Error ? err.message : 'Synchronization failed.');
    } finally {
      syncInFlightRef.current = false;
      setSyncing(false);
    }
  }, [isOnline, user]);

  // Automatically sync when user signs in or network reconnects while signed in
  useEffect(() => {
    if (!user || !isOnline || !supabaseConfigured) {
      return;
    }
    const isNewSession = lastAutoSyncedUserRef.current !== user.id;
    const hasNewPendingWork =
      pendingSyncCount > 0 &&
      (syncBlockedPendingRef.current === null ||
        pendingSyncCount > syncBlockedPendingRef.current);

    if (isNewSession || hasNewPendingWork) {
      lastAutoSyncedUserRef.current = user.id;
      void syncNow();
    }
  }, [user, isOnline, supabaseConfigured, pendingSyncCount, syncNow]);

  const signIn = useCallback(async (email: string, password: string) => {
    const client = getSupabaseClient();
    if (!client) throw new Error('Supabase is not configured.');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
    if (data.user) {
      setActiveDatabaseUser(data.user.id);
      setUser(data.user);
    }
  }, []);

  const signOut = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client) return;
    const prevUserId = user?.id ?? null;

    let hasUnsyncedData = pendingSyncCount > 0 || syncConflicts.length > 0;
    if (prevUserId && !hasUnsyncedData) {
      const userDb = getDatabaseForUser(prevUserId);
      const [accs, exps, incs, conflictsCount] = await Promise.all([
        userDb.accounts.toArray(),
        userDb.expenses.toArray(),
        userDb.otherIncomes.toArray(),
        userDb.syncConflicts.count(),
      ]);
      hasUnsyncedData =
        conflictsCount > 0 ||
        accs.some((r) => r.syncStatus !== 'synced') ||
        exps.some((r) => r.syncStatus !== 'synced') ||
        incs.some((r) => r.syncStatus !== 'synced');
    }

    await client.auth.signOut();
    lastAutoSyncedUserRef.current = null;
    setActiveDatabaseUser(null);
    setUser(null);
    if (prevUserId && !hasUnsyncedData) {
      await clearUserDatabase(prevUserId).catch(() => {});
    }
  }, [pendingSyncCount, syncConflicts.length, user?.id]);

  const value: FinanceContextValue = {
    activeDb,
    accounts,
    expenses,
    otherIncomes,
    syncConflicts,
    pendingSyncCount,
    theme,
    toggleTheme,
    activeTab,
    setActiveTab,
    accountsFilter,
    setAccountsFilter,
    openUnsoldAccounts,
    selectedYear,
    selectedMonth,
    setSelectedPeriod,
    jumpToCurrentMonth,
    modal,
    setModal,
    hasUnsavedChanges,
    setHasUnsavedChanges,
    supabaseConfigured,
    user,
    isOnline,
    syncing,
    lastSyncedAt,
    syncError,
    lastSyncResult,
    syncNow,
    signIn,
    signOut,
  };

  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useFinance(): FinanceContextValue {
  const ctx = useContext(FinanceContext);
  if (!ctx) {
    throw new Error('useFinance must be used inside FinanceProvider');
  }
  return ctx;
}
