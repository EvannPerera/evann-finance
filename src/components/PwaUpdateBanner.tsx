import { useRegisterSW } from 'virtual:pwa-register/react';
import { RefreshCw, X } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';

export function PwaUpdateBanner() {
  const { hasUnsavedChanges } = useFinance();
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-md animate-sheet-up rounded-2xl border border-emerald-500/30 bg-slate-900/95 p-3.5 text-slate-100 shadow-xl backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">App update available</p>
          <p className="text-xs text-slate-300">
            {hasUnsavedChanges
              ? 'Save or close your active form before updating.'
              : 'Reload when ready to apply the latest version.'}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={hasUnsavedChanges}
            onClick={() => void updateServiceWorker(true)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-500 px-3 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Update</span>
          </button>
          <button
            type="button"
            aria-label="Dismiss update notification"
            onClick={() => setNeedRefresh(false)}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
