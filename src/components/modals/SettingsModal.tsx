import React, { useRef, useState } from 'react';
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
import { formatCurrency } from '../../lib/currency';
import { formatLocalDateFull } from '../../lib/dates';
import { resolveSyncConflict } from '../../lib/sync';
import type {
  AccountFundingAllocation,
  AccountTrade,
  BackupPayload,
  CodmAccount,
  Expense,
  Loan,
  LoanRepayment,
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
  const [pendingImport, setPendingImport] = useState<BackupPayload | null>(null);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
        `Exported ${payload.accounts.length} accounts, ${payload.accountTrades?.length ?? 0} trades, ${payload.loans?.length ?? 0} loans, ${payload.loanRepayments?.length ?? 0} repayments, ${payload.expenses.length} expenses, ${payload.otherIncomes.length} incomes.`,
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
        `Restored ${summary.accounts} accounts, ${summary.accountTrades} trades, ${summary.loans} loans, ${summary.loanRepayments} repayments, ${summary.expenses} expenses, and ${summary.otherIncomes} incomes.`,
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
                    return (rec as Expense | OtherIncome).amountMinor;
                  };
                  const getConflictLabel = (
                    rec: SyncConflict['localRecord'],
                  ): string => {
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
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setConflictError(null);
                            void resolveSyncConflict(c.id, 'keep_local', activeDb).catch(
                              (err: unknown) => {
                                setConflictError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to keep local version.',
                                );
                              },
                            );
                          }}
                          className="min-h-[40px] rounded-lg bg-slate-900 px-2 font-semibold text-white dark:bg-slate-700"
                        >
                          Keep Mine
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConflictError(null);
                            void resolveSyncConflict(c.id, 'keep_remote', activeDb).catch(
                              (err: unknown) => {
                                setConflictError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to keep cloud version.',
                                );
                              },
                            );
                          }}
                          className="min-h-[40px] rounded-lg bg-emerald-600 px-2 font-semibold text-white"
                        >
                          Keep Cloud
                        </button>
                      </div>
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
