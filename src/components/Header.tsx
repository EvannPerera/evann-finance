import { Cloud, CloudOff, AlertTriangle, RefreshCw, Settings, HardDrive } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';

export function Header() {
  const {
    supabaseConfigured,
    user,
    isOnline,
    syncing,
    pendingSyncCount,
    syncConflicts,
    setModal,
    syncNow,
  } = useFinance();

  const renderSyncPill = () => {
    if (syncConflicts.length > 0) {
      return (
        <button
          type="button"
          onClick={() => setModal({ type: 'settings' })}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-600 transition hover:bg-amber-500/25 dark:text-amber-400"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{syncConflicts.length} Conflict</span>
        </button>
      );
    }

    if (!supabaseConfigured || !user) {
      return (
        <button
          type="button"
          onClick={() => setModal({ type: 'settings' })}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          title="Running in local-only IndexedDB mode"
        >
          <HardDrive className="h-3.5 w-3.5 shrink-0" />
          <span>Local Only</span>
        </button>
      );
    }

    if (!isOnline) {
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          <CloudOff className="h-3.5 w-3.5 shrink-0" />
          <span>Offline{pendingSyncCount > 0 ? ` (${pendingSyncCount})` : ''}</span>
        </span>
      );
    }

    if (syncing) {
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>Syncing</span>
        </span>
      );
    }

    if (pendingSyncCount > 0) {
      return (
        <button
          type="button"
          onClick={() => void syncNow()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-500/25 dark:text-emerald-300"
        >
          <RefreshCw className="h-3.5 w-3.5 shrink-0" />
          <span>Sync ({pendingSyncCount})</span>
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={() => void syncNow()}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-500/25 dark:text-emerald-300"
      >
        <Cloud className="h-3.5 w-3.5 shrink-0" />
        <span>Synced</span>
      </button>
    );
  };

  return (
    <header className="safe-header sticky top-0 z-30 border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-[#090d16]">
      <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2 px-4 pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-sm font-bold text-slate-950 shadow-sm shadow-emerald-500/20">
            É
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              Évann Finance
            </h1>
            <p className="truncate text-[11px] leading-tight text-slate-500 dark:text-slate-400">
              LKR Personal Ledger
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {renderSyncPill()}
          <button
            type="button"
            onClick={() => setModal({ type: 'settings' })}
            aria-label="Open settings"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-600 transition hover:bg-slate-200 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Settings className="h-5 w-5" />
          </button>
        </div>
      </div>
    </header>
  );
}
