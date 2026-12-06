import { useMemo } from 'react';
import { formatCurrency, minorToInputValue, parseCurrencyInput } from '../../lib/currency';
import type { FundingSource, LoanSummary } from '../../types/finance';

export interface SelectableLoanOption {
  summary: LoanSummary;
  maxAvailableMinor: number;
}

interface FundingAllocationFieldsProps {
  fundingSource: FundingSource;
  onChangeFundingSource: (next: FundingSource) => void;
  purchaseAmountMinor: number | null;
  loanOptions: SelectableLoanOption[];
  selectedAllocations: Record<string, string>;
  onChangeAllocation: (loanId: string, rawAmount: string) => void;
  onToggleLoan: (loanId: string, enabled: boolean) => void;
  sourceLabel?: string;
}

export function FundingAllocationFields({
  fundingSource,
  onChangeFundingSource,
  purchaseAmountMinor,
  loanOptions,
  selectedAllocations,
  onChangeAllocation,
  onToggleLoan,
  sourceLabel = 'Funding Source',
}: FundingAllocationFieldsProps) {
  const { totalAllocatedMinor, invalidEntries } = useMemo(() => {
    let total = 0;
    const errors: string[] = [];

    for (const [loanId, raw] of Object.entries(selectedAllocations)) {
      const option = loanOptions.find((o) => o.summary.loan.id === loanId);
      const lender = option?.summary.loan.lenderName ?? 'Loan';
      if (!raw.trim()) {
        errors.push(`Enter amount for ${lender}.`);
        continue;
      }
      const parsed = parseCurrencyInput(raw);
      if (!parsed.ok) {
        errors.push(`${lender}: ${parsed.error}`);
        continue;
      }
      if (option && parsed.valueMinor > option.maxAvailableMinor) {
        errors.push(
          `${lender} exceeds available ${formatCurrency(option.maxAvailableMinor)}.`,
        );
      }
      total += parsed.valueMinor;
    }

    return { totalAllocatedMinor: total, invalidEntries: errors };
  }, [loanOptions, selectedAllocations]);

  const personalMinor =
    purchaseAmountMinor !== null ? purchaseAmountMinor - totalAllocatedMinor : null;

  const sourceButtons: Array<{ id: FundingSource; label: string }> = [
    { id: 'personal', label: 'Personal' },
    { id: 'borrowed', label: 'Borrowed' },
    { id: 'mixed', label: 'Mixed' },
  ];

  const handleFillLoan = (option: SelectableLoanOption) => {
    const loanId = option.summary.loan.id;
    const currentParsed = parseCurrencyInput(selectedAllocations[loanId] ?? '');
    const currentMinor = currentParsed.ok ? currentParsed.valueMinor : 0;
    const otherAllocatedMinor = totalAllocatedMinor - currentMinor;
    const targetMinor =
      purchaseAmountMinor !== null
        ? Math.min(
            option.maxAvailableMinor,
            Math.max(0, purchaseAmountMinor - otherAllocatedMinor),
          )
        : option.maxAvailableMinor;

    if (targetMinor > 0) {
      onChangeAllocation(loanId, minorToInputValue(targetMinor));
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
      <div>
        <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
          {sourceLabel}
        </span>
        <div
          role="radiogroup"
          aria-label={sourceLabel}
          className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900"
        >
          {sourceButtons.map((btn) => {
            const active = fundingSource === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChangeFundingSource(btn.id)}
                className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition ${
                  active
                    ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>
      </div>

      {fundingSource !== 'personal' && (
        <div className="space-y-2.5">
          {loanOptions.length === 0 ? (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              No loans have available unallocated funds. Record a new loan first to use
              borrowed or mixed funding.
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Select one or more loans to allocate:
              </p>
              {loanOptions.map((option) => {
                const loan = option.summary.loan;
                const isSelected = Object.prototype.hasOwnProperty.call(
                  selectedAllocations,
                  loan.id,
                );
                const rawVal = selectedAllocations[loan.id] ?? '';

                return (
                  <div
                    key={loan.id}
                    className={`rounded-xl border p-2.5 transition ${
                      isSelected
                        ? 'border-sky-500/50 bg-white dark:bg-slate-900'
                        : 'border-slate-200 bg-white/60 dark:border-slate-800 dark:bg-slate-900/30'
                    }`}
                  >
                    <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          aria-label={`Use loan from ${loan.lenderName}`}
                          onChange={(e) => onToggleLoan(loan.id, e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                          {loan.lenderName}
                        </span>
                      </span>
                      <span className="tabular-nums shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                        Avail: {formatCurrency(option.maxAvailableMinor)}
                      </span>
                    </label>

                    {isSelected && (
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={`Allocation from ${loan.lenderName} (LKR)`}
                          placeholder="0.00"
                          value={rawVal}
                          onChange={(e) => onChangeAllocation(loan.id, e.target.value)}
                          className="tabular-nums min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-base font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                        <button
                          type="button"
                          onClick={() => handleFillLoan(option)}
                          className="min-h-[44px] shrink-0 rounded-xl border border-slate-200 bg-slate-100 px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          Fill
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Live Breakdown */}
          <div className="space-y-1 rounded-xl bg-white p-3 text-xs dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Borrowed Funds</span>
              <span className="tabular-nums font-semibold text-sky-600 dark:text-sky-400">
                {formatCurrency(totalAllocatedMinor)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">
                Personal Funds (Auto)
              </span>
              <span
                className={`tabular-nums font-semibold ${
                  personalMinor !== null && personalMinor < 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {personalMinor !== null ? formatCurrency(personalMinor) : '—'}
              </span>
            </div>
            {invalidEntries.length > 0 && (
              <p className="pt-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                {invalidEntries[0]}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
