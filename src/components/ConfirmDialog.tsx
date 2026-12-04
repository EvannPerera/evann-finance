import { AlertTriangle } from 'lucide-react';
import { KeyboardAwareModal } from './modals/KeyboardAwareModal';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  destructive = true,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <KeyboardAwareModal
      open={open}
      onClose={onCancel}
      labelledBy="confirm-dialog-title"
      variant="dialog"
      maxWidthClass="max-w-sm"
      zIndexClass="z-[60]"
      header={
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
              destructive
                ? 'bg-rose-500/15 text-rose-500'
                : 'bg-amber-500/15 text-amber-500'
            }`}
          >
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h3
            id="confirm-dialog-title"
            className="min-w-0 text-base font-semibold text-slate-900 dark:text-slate-50"
          >
            {title}
          </h3>
        </div>
      }
      footer={
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`min-h-[44px] rounded-2xl px-4 text-sm font-semibold text-white transition active:scale-[0.98] ${
              destructive
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-emerald-600 hover:bg-emerald-500'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      <p className="text-sm leading-relaxed break-words text-slate-600 dark:text-slate-300">
        {description}
      </p>
    </KeyboardAwareModal>
  );
}
