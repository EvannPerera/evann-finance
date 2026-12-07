import React, { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Cloud,
  Download,
  HardDrive,
  LogOut,
  Moon,
  RefreshCw,
  Smartphone,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import {
  exportBackupPayload,
  importBackupPayload,
  validateBackupPayload,
} from '../../db/backup';
import { calculateCashBalancePosition } from '../../lib/calculations';
import { formatCurrency } from '../../lib/currency';
import { formatLocalDateFull } from '../../lib/dates';
import {
  getOpeningBalanceConflictMeta,
  resolveSyncConflict,
} from '../../lib/sync';
import type {
  AccountFundingAllocation,
  AccountTrade,
  BackupPayload,
  CodmAccount,
  Expense,
  Loan,
  LoanRepayment,
  OpeningBalance,
  OtherIncome,
  SyncConflict,
} from '../../types/finance';
import { ConfirmDialog } from '../ConfirmDialog';
import { KeyboardAwareModal } from './KeyboardAwareModal';

export function SettingsModal() {
  const {
    activeDb,
    modal,
    setModal,
    theme,
    toggleTheme,
    supabaseConfigured,
    user,
    isOnline,
    syncing,
    lastSyncedAt,
    syncError,
    pendingSyncCount,
    syncConflicts,
    cashPosition,
    accounts,
    accountTrades,
    loans,
    loanRepayments,
    accountFundingAllocations,
    openingBalances,
    otherIncomes,
    expenses,
    syncNow,
    signIn,
    signOut,
  } = useFinance();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [pendingObResolution, setPendingObResolution] = useState<{
    conflictId: string;
    resolution: 'keep_local' | 'keep_remote';
    competingRemoteSourceAction: 'restore_source' | 'keep_retired';
  } | null>(null);
  const [pendingImport, setPendingImport] = useState<BackupPayload | null>(null);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const conflictSourceRecords = useLiveQuery(async () => {
    const incMap = new Map<string, OtherIncome>();
    const expMap = new Map<string, Expense>();
    for (const c of syncConflicts) {
      if (c.entityType !== 'opening_balance') continue;
      for (const ob of [
        c.localRecord as OpeningBalance,
        c.remoteRecord as OpeningBalance,
      ]) {
        if (!ob.convertedFromId || !ob.convertedFromType) continue;
        if (ob.convertedFromType === 'income' && !incMap.has(ob.convertedFromId)) {
          const rec = await activeDb.otherIncomes.get(ob.convertedFromId);
          if (rec) incMap.set(ob.convertedFromId, rec);
        } else if (
          ob.convertedFromType === 'expense' &&
          !expMap.has(ob.convertedFromId)
        ) {
          const rec = await activeDb.expenses.get(ob.convertedFromId);
          if (rec) expMap.set(ob.convertedFromId, rec);
        }
      }
    }
    return { incMap, expMap };
  }, [activeDb, syncConflicts]);

  if (!modal || modal.type !== 'settings') {
    return null;
  }

  const handleClose = () => setModal(null);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthMessage(null);
    setAuthLoading(true);
    try {
      await signIn(email.trim(), password);
      setAuthMessage('Signed in. You can now sync your cloud backup.');
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleExport = async () => {
    setBackupError(null);
    setBackupMessage(null);
    try {
      const payload = await exportBackupPayload(activeDb);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `evann-finance-backup-${dateStamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupMessage(
        `Exported ${payload.accounts.length} accounts, ${payload.accountTrades?.length ?? 0} trades, ${payload.loans?.length ?? 0} loans, ${payload.loanRepayments?.length ?? 0} repayments, ${payload.expenses.length} expenses, ${payload.otherIncomes.length} incomes${payload.openingBalances?.length ? `, ${payload.openingBalances.length} opening balance` : ''}.`,
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setBackupError(null);
    setBackupMessage(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const validated = validateBackupPayload(parsed);
      setPendingImport(validated);
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : 'Invalid JSON backup file.',
      );
    }
  };

  const confirmImport = async () => {
    if (!pendingImport) return;
    try {
      const summary = await importBackupPayload(pendingImport, activeDb);
      setPendingImport(null);
      setBackupMessage(
        `Restored ${summary.accounts} accounts, ${summary.accountTrades} trades, ${summary.loans} loans, ${summary.loanRepayments} repayments, ${summary.expenses} expenses, ${summary.otherIncomes} incomes${summary.openingBalances ? `, and ${summary.openingBalances} opening balance` : ''}.`,
      );
    } catch (err) {
      setPendingImport(null);
      setBackupError(err instanceof Error ? err.message : 'Restore failed.');
    }
  };

  return (
    <>
      <KeyboardAwareModal
        open={true}
        onClose={handleClose}
        labelledBy="settings-title"
        variant="sheet"
        maxWidthClass="max-w-lg"
        header={
          <div className="flex items-center justify-between gap-2">
            <h2
              id="settings-title"
              className="min-w-0 truncate text-lg font-semibold text-slate-900 dark:text-slate-50"
            >
              Settings & Data
            </h2>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close settings"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Appearance */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Appearance
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Switch between dark and light theme
                </p>
              </div>
              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                {theme === 'dark' ? (
                  <>
                    <Sun className="h-4 w-4 text-amber-400" />
                    <span>Light Mode</span>
                  </>
                ) : (
                  <>
                    <Moon className="h-4 w-4 text-indigo-500" />
                    <span>Dark Mode</span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Cloud Sync & Mode */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {supabaseConfigured && user ? (
                  <Cloud className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <HardDrive className="h-4 w-4 shrink-0 text-slate-500" />
                )}
                <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {supabaseConfigured && user
                    ? 'Authenticated Cloud Mode'
                    : 'Local-Only Mode'}
                </h3>
              </div>
              <span className="shrink-0 rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {pendingSyncCount} pending
              </span>
            </div>

            {!supabaseConfigured ? (
              <div className="rounded-xl bg-white p-3 text-xs leading-relaxed text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                <p className="font-medium text-slate-800 dark:text-slate-200">
                  Supabase credentials are not configured.
                </p>
                <p className="mt-1 break-words">
                  All records are saved locally in IndexedDB and work offline. To enable
                  private cloud sync, configure{' '}
                  <code className="rounded bg-slate-200 px-1 dark:bg-slate-800">
                    VITE_SUPABASE_URL
                  </code>{' '}
                  and{' '}
                  <code className="rounded bg-slate-200 px-1 dark:bg-slate-800">
                    VITE_SUPABASE_ANON_KEY
                  </code>{' '}
                  and apply{' '}
                  <code className="rounded bg-slate-200 px-1 dark:bg-slate-800">
                    supabase/migrations/001_initial_schema.sql
                  </code>
                  .
                </p>
              </div>
            ) : user ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-300">
                  <p className="break-all font-medium">Signed in as {user.email}</p>
                  <p className="mt-0.5 opacity-80">
                    {lastSyncedAt
                      ? `Last synced: ${formatLocalDateFull(lastSyncedAt)}`
                      : 'Not synced yet'}
                  </p>
                </div>

                {syncError && (
                  <p className="break-words rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
                    {syncError}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={syncing || !isOnline}
                    onClick={() => void syncNow()}
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                    <span>{syncing ? 'Syncing...' : isOnline ? 'Sync Now' : 'Offline'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (pendingSyncCount > 0 || syncConflicts.length > 0) {
                        setConfirmSignOutOpen(true);
                      } else {
                        void signOut();
                      }
                    }}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-2.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Sign in with your provisioned account to back up and synchronize your ledger.
                </p>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  autoComplete="current-password"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                {authError && (
                  <p className="break-words text-xs text-rose-600 dark:text-rose-400">{authError}</p>
                )}
                {authMessage && (
                  <p className="break-words text-xs text-emerald-600 dark:text-emerald-400">{authMessage}</p>
                )}
                <button
                  type="submit"
                  disabled={authLoading}
                  className="min-h-[44px] w-full rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {authLoading ? 'Signing in...' : 'Sign In'}
                </button>
              </form>
            )}
          </section>

          {/* Sync Conflicts */}
          {syncConflicts.length > 0 && (
            <section className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
              <div className="mb-2 flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <h3 className="text-sm font-semibold">
                  Sync Conflicts ({syncConflicts.length})
                </h3>
              </div>
              <p className="mb-3 text-xs text-slate-600 dark:text-slate-300">
                Conflicting edits were preserved safely. Choose which version to keep:
              </p>
              <div className="space-y-2.5">
                {syncConflicts.map((c: SyncConflict) => {
                  const getConflictAmount = (
                    rec: SyncConflict['localRecord'],
                  ): number => {
                    if (c.entityType === 'account') {
                      return (rec as CodmAccount).purchaseAmountMinor;
                    }
                    if (c.entityType === 'account_trade') {
                      return (rec as AccountTrade).incomingCarryingCostMinor;
                    }
                    if (c.entityType === 'loan') {
                      return (rec as Loan).principalAmountMinor;
                    }
                    if (
                      c.entityType === 'loan_repayment' ||
                      c.entityType === 'account_funding_allocation'
                    ) {
                      return (rec as LoanRepayment | AccountFundingAllocation).amountMinor;
                    }
                    if (c.entityType === 'opening_balance') {
                      return (rec as OpeningBalance).amountMinor;
                    }
                    return (rec as Expense | OtherIncome).amountMinor;
                  };
                  const getConflictLabel = (
                    rec: SyncConflict['localRecord'],
                  ): string => {
                    if (c.entityType === 'opening_balance') {
                      return (rec as OpeningBalance).remark || 'Opening Balance';
                    }
                    if (c.entityType === 'account_trade') {
                      return (rec as AccountTrade).notes || 'Account trade-in';
                    }
                    if (c.entityType === 'loan') {
                      return (rec as Loan).lenderName;
                    }
                    if (c.entityType === 'loan_repayment') {
                      return (rec as LoanRepayment).remark || 'Loan repayment';
                    }
                    if (c.entityType === 'account_funding_allocation') {
                      return 'Purchase funding allocation';
                    }
                    return (rec as CodmAccount | Expense | OtherIncome).remark;
                  };

                  const localAmount = getConflictAmount(c.localRecord);
                  const remoteAmount = getConflictAmount(c.remoteRecord);

                  const isObConflict = c.entityType === 'opening_balance';
                  const localOb = isObConflict ? (c.localRecord as OpeningBalance) : null;
                  const remoteOb = isObConflict ? (c.remoteRecord as OpeningBalance) : null;
                  const localObSrc =
                    localOb?.convertedFromId && localOb.convertedFromType
                      ? localOb.convertedFromType === 'income'
                        ? conflictSourceRecords?.incMap.get(localOb.convertedFromId)
                        : conflictSourceRecords?.expMap.get(localOb.convertedFromId)
                      : undefined;
                  const obMeta = isObConflict
                    ? getOpeningBalanceConflictMeta(c, localObSrc?.amountMinor ?? null)
                    : null;

                  const activePendingConfirm =
                    pendingObResolution?.conflictId === c.id ? pendingObResolution : null;

                  const pushRestoredIncome = (
                    list: OtherIncome[],
                    rec: OtherIncome | undefined,
                  ) => {
                    if (!rec) return list;
                    return [...list.filter((i) => i.id !== rec.id), { ...rec, deletedAt: null }];
                  };
                  const pushRestoredExpense = (
                    list: Expense[],
                    rec: Expense | undefined,
                  ) => {
                    if (!rec) return list;
                    return [...list.filter((e) => e.id !== rec.id), { ...rec, deletedAt: null }];
                  };

                  const simulateObCashAfter = (
                    resolution: 'keep_local' | 'keep_remote',
                    remoteAction: 'restore_source' | 'keep_retired',
                  ): number | null => {
                    if (!localOb || !remoteOb) return null;
                    let simObs = openingBalances.filter((o) => o.id !== localOb.id);
                    let simIncomes = [...otherIncomes];
                    let simExpenses = [...expenses];

                    if (resolution === 'keep_remote') {
                      if (!obMeta?.isRemotePlaceholder) {
                        simObs = simObs.filter((o) => o.id !== remoteOb.id);
                        simObs.push({ ...remoteOb });
                      }
                      if (localOb.convertedFromId && !c.remoteSourceDeleted) {
                        if (localOb.convertedFromType === 'income') {
                          simIncomes = pushRestoredIncome(
                            simIncomes,
                            (c.remoteSourceRecord as OtherIncome | undefined) ??
                              (localObSrc as OtherIncome | undefined),
                          );
                        } else {
                          simExpenses = pushRestoredExpense(
                            simExpenses,
                            (c.remoteSourceRecord as Expense | undefined) ??
                              (localObSrc as Expense | undefined),
                          );
                        }
                      }
                    } else {
                      simObs = simObs.filter((o) => o.id !== remoteOb.id);
                      simObs.push({ ...localOb, deletedAt: localOb.deletedAt ?? null });
                      if (
                        obMeta?.isCompetingRemote &&
                        remoteOb.convertedFromId &&
                        remoteAction === 'restore_source'
                      ) {
                        if (remoteOb.convertedFromType === 'income') {
                          simIncomes = pushRestoredIncome(
                            simIncomes,
                            conflictSourceRecords?.incMap.get(remoteOb.convertedFromId),
                          );
                        } else {
                          simExpenses = pushRestoredExpense(
                            simExpenses,
                            conflictSourceRecords?.expMap.get(remoteOb.convertedFromId),
                          );
                        }
                      }
                    }

                    return calculateCashBalancePosition(accounts, simExpenses, simIncomes, {
                      loans,
                      repayments: loanRepayments,
                      allocations: accountFundingAllocations,
                      trades: accountTrades,
                      openingBalances: simObs,
                    }).availableCashMinor;
                  };

                  const previewAfterCash =
                    activePendingConfirm && isObConflict
                      ? simulateObCashAfter(
                          activePendingConfirm.resolution,
                          activePendingConfirm.competingRemoteSourceAction,
                        )
                      : null;

                  const handleClickResolution = (res: 'keep_local' | 'keep_remote') => {
                    setConflictError(null);
                    if (isObConflict && obMeta) {
                      const needsConfirm =
                        res === 'keep_local'
                          ? obMeta.requiresConfirmOnKeepLocal
                          : obMeta.requiresConfirmOnKeepRemote ||
                            obMeta.hasLocalConversion;
                      if (needsConfirm) {
                        setPendingObResolution({
                          conflictId: c.id,
                          resolution: res,
                          competingRemoteSourceAction: 'restore_source',
                        });
                        return;
                      }
                    }
                    void resolveSyncConflict(c.id, res, activeDb).catch((err: unknown) => {
                      setConflictError(
                        err instanceof Error
                          ? err.message
                          : 'Unable to resolve sync conflict.',
                      );
                    });
                  };

                  return (
                    <div
                      key={c.id}
                      className="rounded-xl border border-amber-500/30 bg-white p-3 text-xs dark:bg-slate-900"
                    >
                      <p className="break-words font-semibold text-slate-900 dark:text-slate-100">
                        {getConflictLabel(c.localRecord)} ({c.entityType})
                      </p>
                      {c.reason && (
                        <p className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                          {c.reason}
                        </p>
                      )}
                      {isObConflict && localOb && remoteOb && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px] font-semibold">
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            Mine:{' '}
                            {localOb.convertedFromType === 'income'
                              ? 'Converted Income'
                              : localOb.convertedFromType === 'expense'
                                ? 'Converted Expense'
                                : 'Standalone Balance'}
                          </span>
                          {!obMeta?.isRemotePlaceholder && (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                              Cloud:{' '}
                              {remoteOb.convertedFromType === 'income'
                                ? 'Converted Income'
                                : remoteOb.convertedFromType === 'expense'
                                  ? 'Converted Expense'
                                  : 'Standalone Balance'}
                            </span>
                          )}
                          {c.remoteSourceDeleted && (
                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-rose-700 dark:text-rose-300">
                              Original Record Deleted on Cloud
                            </span>
                          )}
                        </div>
                      )}
                      <div className="mt-1.5 grid grid-cols-2 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                        <div className="min-w-0 rounded-lg bg-slate-100 p-2 dark:bg-slate-800">
                          <span className="block font-medium">This Device</span>
                          <span className="tabular-nums break-words">{formatCurrency(localAmount)}</span>
                        </div>
                        <div className="min-w-0 rounded-lg bg-slate-100 p-2 dark:bg-slate-800">
                          <span className="block font-medium">Cloud Version</span>
                          <span className="tabular-nums break-words">{formatCurrency(remoteAmount)}</span>
                        </div>
                      </div>

                      {activePendingConfirm && obMeta ? (
                        <div className="mt-2.5 space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px]">
                          <p className="font-semibold text-amber-900 dark:text-amber-200">
                            Confirm Financial Impact (
                            {activePendingConfirm.resolution === 'keep_local'
                              ? 'Keep Mine'
                              : 'Keep Cloud'}
                            )
                          </p>
                          <p className="text-slate-700 dark:text-slate-300">
                            {activePendingConfirm.resolution === 'keep_local'
                              ? obMeta.turnsIntoStandaloneOnKeepLocal
                                ? 'The original transaction was deleted on the cloud. Confirming will keep this balance as a standalone Opening Balance cash injection rather than a linked conversion.'
                                : obMeta.replacesCompetingConversionOnKeepLocal
                                  ? 'Keeping your pending conversion preserves its original transaction link and replaces the competing cloud Opening Balance.'
                                  : 'Confirming applies your local Opening Balance changes.'
                              : c.remoteSourceDeleted
                                ? 'The original record was deleted on the cloud. Confirming removes this pending conversion.'
                                : 'Keeping the cloud version will cancel this pending conversion and restore the original income or expense record.'}
                          </p>

                          {activePendingConfirm.resolution === 'keep_local' &&
                            obMeta.requiresRemoteSourceActionOnKeepLocal && (
                              <div className="space-y-1">
                                <p className="font-medium text-slate-800 dark:text-slate-200">
                                  What should happen to the competing cloud conversion&apos;s source record?
                                </p>
                                <div className="grid grid-cols-2 gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPendingObResolution({
                                        ...activePendingConfirm,
                                        competingRemoteSourceAction: 'restore_source',
                                      })
                                    }
                                    className={`rounded-lg border px-2 py-1.5 font-semibold transition ${
                                      activePendingConfirm.competingRemoteSourceAction ===
                                      'restore_source'
                                        ? 'border-emerald-600 bg-emerald-600 text-white'
                                        : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                                    }`}
                                  >
                                    Restore Cloud Source
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPendingObResolution({
                                        ...activePendingConfirm,
                                        competingRemoteSourceAction: 'keep_retired',
                                      })
                                    }
                                    className={`rounded-lg border px-2 py-1.5 font-semibold transition ${
                                      activePendingConfirm.competingRemoteSourceAction ===
                                      'keep_retired'
                                        ? 'border-rose-600 bg-rose-600 text-white'
                                        : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                                    }`}
                                  >
                                    Keep Cloud Retired
                                  </button>
                                </div>
                              </div>
                            )}

                          {previewAfterCash !== null && (
                            <div className="flex items-center justify-between rounded-lg bg-white/80 px-2.5 py-1.5 font-semibold text-slate-800 dark:bg-slate-900/70 dark:text-slate-200">
                              <span>Available Cash Effect</span>
                              <span className="tabular-nums">
                                {formatCurrency(cashPosition.availableCashMinor)} →{' '}
                                {formatCurrency(previewAfterCash)}
                              </span>
                            </div>
                          )}

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => setPendingObResolution(null)}
                              className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConflictError(null);
                                void resolveSyncConflict(
                                  c.id,
                                  activePendingConfirm.resolution,
                                  activeDb,
                                  {
                                    confirmSemanticChange: true,
                                    competingRemoteSourceAction:
                                      obMeta.requiresRemoteSourceActionOnKeepLocal
                                        ? activePendingConfirm.competingRemoteSourceAction
                                        : undefined,
                                  },
                                )
                                  .then(() => setPendingObResolution(null))
                                  .catch((err: unknown) => {
                                    setConflictError(
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to resolve sync conflict.',
                                    );
                                  });
                              }}
                              className="min-h-[36px] rounded-lg bg-amber-600 px-2 font-semibold text-white"
                            >
                              Confirm & Apply
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-2 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => handleClickResolution('keep_local')}
                            className="min-h-[40px] rounded-lg bg-slate-900 px-2 font-semibold text-white dark:bg-slate-700"
                          >
                            Keep Mine
                          </button>
                          <button
                            type="button"
                            onClick={() => handleClickResolution('keep_remote')}
                            className="min-h-[40px] rounded-lg bg-emerald-600 px-2 font-semibold text-white"
                          >
                            Keep Cloud
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {conflictError && (
                  <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
                    {conflictError}
                  </p>
                )}
              </div>
            </section>
          )}

          {/* JSON Backup Export / Import */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              JSON Backup & Restore
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Export your entire local ledger or restore from a validated JSON backup.
            </p>

            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleExport()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                <Download className="h-4 w-4 shrink-0" />
                <span>Export JSON</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                <Upload className="h-4 w-4 shrink-0" />
                <span>Import JSON</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => void handleFileChange(e)}
              />
            </div>

            {backupMessage && (
              <p className="mt-2.5 break-words rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400">
                {backupMessage}
              </p>
            )}
            {backupError && (
              <p className="mt-2.5 break-words rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
                {backupError}
              </p>
            )}
          </section>

          {/* iPhone Safari Install Instructions */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="mb-2 flex items-center gap-2">
              <Smartphone className="h-4 w-4 shrink-0 text-emerald-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Install on iPhone (Safari)
              </h3>
            </div>
            <ol className="list-inside list-decimal space-y-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <li>Open Évann Finance in Safari on your iPhone.</li>
              <li>Tap the Share icon at the bottom of Safari.</li>
              <li>Scroll down and tap &ldquo;Add to Home Screen&rdquo;, then tap &ldquo;Add&rdquo;.</li>
              <li>Launch &ldquo;Finance&rdquo; from your Home Screen for full-screen standalone mode.</li>
            </ol>
          </section>
        </div>
      </KeyboardAwareModal>

      <ConfirmDialog
        open={pendingImport !== null}
        title="Replace existing records?"
        description={
          pendingImport
            ? `This backup contains ${pendingImport.accounts.length} accounts, ${pendingImport.accountTrades?.length ?? 0} trades, ${pendingImport.loans?.length ?? 0} loans, ${pendingImport.expenses.length} expenses, and ${pendingImport.otherIncomes.length} other incomes. Restoring it will replace all current records on this device.`
            : ''
        }
        confirmLabel="Replace & Restore"
        destructive={true}
        onConfirm={() => void confirmImport()}
        onCancel={() => setPendingImport(null)}
      />

      <ConfirmDialog
        open={confirmSignOutOpen}
        title="Sign out with unsynchronized changes?"
        description={`You have ${pendingSyncCount} unsynchronized record(s) and ${syncConflicts.length} unresolved conflict(s). They will remain safely stored on this device for your account until you sign back in, and will not be deleted or visible to other users.`}
        confirmLabel="Sign Out Safely"
        destructive={false}
        onConfirm={() => {
          setConfirmSignOutOpen(false);
          void signOut();
        }}
        onCancel={() => setConfirmSignOutOpen(false)}
      />
    </>
  );
}
