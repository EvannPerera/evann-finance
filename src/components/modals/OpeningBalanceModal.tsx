import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Check, RotateCcw, Trash2, Wallet, X } from 'lucide-react';
import { useFinance, type OpeningBalanceConversionTarget } from '../../context/FinanceContext';
import {
  convertRecordToOpeningBalance,
  createOpeningBalance,
  deleteOpeningBalance,
  reverseOpeningBalanceConversion,
  updateOpeningBalance,
} from '../../db/database';
import {
  calculateMonthlySummary,
  calculatePreEffectiveCashSummary,
} from '../../lib/calculations';
import { formatCurrency, minorToInputValue, parseCurrencyInput } from '../../lib/currency';
import {
  formatLocalDateTime,
  fromLocalDateTimeInputValue,
  getLocalYearMonth,
  toLocalDateTimeInputValue,
} from '../../lib/dates';
import { ConfirmDialog } from '../ConfirmDialog';
import { KeyboardAwareModal } from './KeyboardAwareModal';

type ModeTab = 'entry' | 'convert';

export function OpeningBalanceModal() {
  const {
    activeDb,
    modal,
    setModal,
    setHasUnsavedChanges,
    activeOpeningBalance,
    cashPosition,
    accounts,
    accountTrades,
    loans,
    loanRepayments,
    accountFundingAllocations,
    openingBalances,
    otherIncomes,
    expenses,
  } = useFinance();

  const [modeTab, setModeTab] = useState<ModeTab>('entry');
  const [sign, setSign] = useState<1 | -1>(1);
  const [amountInput, setAmountInput] = useState('');
  const [remark, setRemark] = useState('');
  const [dateInput, setDateInput] = useState('');

  // Conversion selection & review
  const [selectedSource, setSelectedSource] =
    useState<OpeningBalanceConversionTarget | null>(null);
  const [confirmConversionStep, setConfirmConversionStep] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [removalChoiceStep, setRemovalChoiceStep] = useState(false);

  const isOpen = modal?.type === 'opening_balance';
  const initialConversion =
    modal?.type === 'opening_balance' ? modal.initialConversionSource : undefined;
  const openRemovalChoice =
    modal?.type === 'opening_balance' ? Boolean(modal.openRemovalChoice) : false;

  useEffect(() => {
    setError(null);
    setSubmitting(false);
    setConfirmDeleteOpen(false);
    setRemovalChoiceStep(false);

    if (!isOpen) {
      setConfirmConversionStep(false);
      setSelectedSource(null);
      return;
    }

    if (initialConversion) {
      const rec = initialConversion.record;
      setModeTab('convert');
      setSelectedSource(initialConversion);
      setSign(1); // Clear default positive opening surplus when converting mislogged/carry-over entries; user may switch to Deficit for expense
      setAmountInput(minorToInputValue(rec.amountMinor));
      setRemark(rec.remark);
      setDateInput(toLocalDateTimeInputValue(rec.occurredAt));
      setConfirmConversionStep(true);
      setHasUnsavedChanges(false);
      return;
    }

    if (activeOpeningBalance) {
      setModeTab('entry');
      setSign(activeOpeningBalance.amountMinor < 0 ? -1 : 1);
      setAmountInput(minorToInputValue(Math.abs(activeOpeningBalance.amountMinor)));
      setRemark(activeOpeningBalance.remark);
      setDateInput(toLocalDateTimeInputValue(activeOpeningBalance.effectiveAt));
      setSelectedSource(null);
      setConfirmConversionStep(false);
      setRemovalChoiceStep(
        openRemovalChoice &&
          Boolean(
            activeOpeningBalance.convertedFromId &&
              activeOpeningBalance.convertedFromType,
          ),
      );
      setHasUnsavedChanges(false);
      return;
    }

    setModeTab('entry');
    setSign(1);
    setAmountInput('');
    setRemark('');
    setDateInput(toLocalDateTimeInputValue(new Date()));
    setSelectedSource(null);
    setConfirmConversionStep(false);
    setHasUnsavedChanges(false);
  }, [
    isOpen,
    initialConversion,
    activeOpeningBalance,
    openRemovalChoice,
    setHasUnsavedChanges,
  ]);

  const parsedMagnitude = useMemo(() => {
    const trimmed = amountInput.trim();
    if (!trimmed) return { ok: false as const, valueMinor: 0 };
    if (trimmed === '0' || trimmed === '0.0' || trimmed === '0.00') {
      return { ok: true as const, valueMinor: 0 };
    }
    return parseCurrencyInput(trimmed);
  }, [amountInput]);

  const proposedSignedMinor = useMemo(() => {
    if (!parsedMagnitude.ok) return null;
    if (parsedMagnitude.valueMinor === 0) return 0;
    return sign * parsedMagnitude.valueMinor;
  }, [parsedMagnitude, sign]);

  const convertibleCandidates = useMemo<OpeningBalanceConversionTarget[]>(() => {
    const items: OpeningBalanceConversionTarget[] = [
      ...otherIncomes.map((record) => ({ sourceType: 'income' as const, record })),
      ...expenses.map((record) => ({ sourceType: 'expense' as const, record })),
    ];
    items.sort(
      (a, b) =>
        new Date(b.record.occurredAt).getTime() - new Date(a.record.occurredAt).getTime(),
    );
    return items;
  }, [otherIncomes, expenses]);

  const effectiveIsoForPreview = useMemo(
    () => fromLocalDateTimeInputValue(dateInput),
    [dateInput],
  );

  const loanCalcCtx = useMemo(
    () => ({
      loans,
      repayments: loanRepayments,
      allocations: accountFundingAllocations,
      trades: accountTrades,
      openingBalances,
    }),
    [loans, loanRepayments, accountFundingAllocations, accountTrades, openingBalances],
  );

  const preEffectiveSummary = useMemo(() => {
    if (!effectiveIsoForPreview) return { priorNetCashMinor: 0, priorRecordCount: 0 };
    return calculatePreEffectiveCashSummary(
      accounts,
      expenses,
      otherIncomes,
      loanCalcCtx,
      effectiveIsoForPreview,
      selectedSource
        ? { sourceType: selectedSource.sourceType, id: selectedSource.record.id }
        : null,
    );
  }, [accounts, expenses, otherIncomes, loanCalcCtx, effectiveIsoForPreview, selectedSource]);

  const sourceMonthReportImpact = useMemo(() => {
    if (modeTab !== 'convert' || !selectedSource || proposedSignedMinor === null) {
      return null;
    }
    const { year, month } = getLocalYearMonth(selectedSource.record.occurredAt);
    const before = calculateMonthlySummary(
      accounts,
      expenses,
      otherIncomes,
      year,
      month,
      loanCalcCtx,
    );
    const afterIncome =
      selectedSource.sourceType === 'income'
        ? Math.max(0, before.otherIncomeMinor - selectedSource.record.amountMinor)
        : before.otherIncomeMinor;
    const afterExpense =
      selectedSource.sourceType === 'expense'
        ? Math.max(0, before.expensesMinor - selectedSource.record.amountMinor)
        : before.expensesMinor;
    const afterEarnings =
      selectedSource.sourceType === 'income'
        ? before.netEarningsMinor - selectedSource.record.amountMinor
        : before.netEarningsMinor + selectedSource.record.amountMinor;
    return {
      year,
      month,
      beforeIncome: before.otherIncomeMinor,
      afterIncome,
      beforeExpense: before.expensesMinor,
      afterExpense,
      beforeEarnings: before.netEarningsMinor,
      afterEarnings,
    };
  }, [accounts, expenses, otherIncomes, loanCalcCtx, modeTab, selectedSource, proposedSignedMinor]);

  if (!isOpen) {
    return null;
  }

  const markDirty = () => setHasUnsavedChanges(true);

  const handleClose = () => {
    setHasUnsavedChanges(false);
    setModal(null);
  };

  // Preview resulting available cash balance
  const currentAvailableMinor = cashPosition.availableCashMinor;
  const existingObMinor = activeOpeningBalance?.amountMinor ?? 0;
  let previewCashAfterMinor: number | null = null;
  let conversionSourceCashDeltaMinor = 0;

  if (proposedSignedMinor !== null) {
    if (modeTab === 'convert' && selectedSource) {
      // Removing old income (-amount) or expense (+amount), then adding opening balance (+proposedSignedMinor)
      conversionSourceCashDeltaMinor =
        selectedSource.sourceType === 'income'
          ? -selectedSource.record.amountMinor
          : selectedSource.record.amountMinor;
      previewCashAfterMinor =
        currentAvailableMinor + conversionSourceCashDeltaMinor + proposedSignedMinor;
    } else {
      previewCashAfterMinor = currentAvailableMinor - existingObMinor + proposedSignedMinor;
    }
  }

  const handleSelectCandidate = (candidate: OpeningBalanceConversionTarget) => {
    setError(null);
    setSelectedSource(candidate);
    setSign(1);
    setAmountInput(minorToInputValue(candidate.record.amountMinor));
    setRemark(candidate.record.remark);
    setDateInput(toLocalDateTimeInputValue(candidate.record.occurredAt));
    markDirty();
  };

  const handleSubmitEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (modeTab === 'convert') {
      if (!selectedSource) {
        setError('Select an existing income or expense record to convert.');
        return;
      }
      if (!confirmConversionStep) {
        if (proposedSignedMinor === null) {
          setError('Enter a valid amount before reviewing conversion.');
          return;
        }
        const effectiveIso = fromLocalDateTimeInputValue(dateInput);
        if (!effectiveIso) {
          setError('Enter a valid effective date and time.');
          return;
        }
        setConfirmConversionStep(true);
        return;
      }
      return;
    }

    if (proposedSignedMinor === null) {
      setError('Enter a valid opening balance amount (0 or greater magnitude).');
      return;
    }
    const effectiveIso = fromLocalDateTimeInputValue(dateInput);
    if (!effectiveIso) {
      setError('Enter a valid effective date and time.');
      return;
    }

    setSubmitting(true);
    try {
      if (activeOpeningBalance) {
        await updateOpeningBalance(
          {
            id: activeOpeningBalance.id,
            amountMinor: proposedSignedMinor,
            effectiveAt: effectiveIso,
            remark,
          },
          activeDb,
        );
      } else {
        await createOpeningBalance(
          {
            amountMinor: proposedSignedMinor,
            effectiveAt: effectiveIso,
            remark,
          },
          activeDb,
        );
      }
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save opening balance.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmConversion = async () => {
    if (!selectedSource) return;
    if (proposedSignedMinor === null) {
      setError('Enter a valid opening balance amount.');
      return;
    }
    const effectiveIso = fromLocalDateTimeInputValue(dateInput);
    if (!effectiveIso) {
      setError('Enter a valid effective date and time.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await convertRecordToOpeningBalance(
        {
          sourceType: selectedSource.sourceType,
          sourceId: selectedSource.record.id,
          amountMinor: proposedSignedMinor,
          effectiveAt: effectiveIso,
          remark: remark.trim() || selectedSource.record.remark,
        },
        activeDb,
      );
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not convert record.');
    } finally {
      setSubmitting(false);
    }
  };

  const isConvertedActive = Boolean(
    activeOpeningBalance?.convertedFromId && activeOpeningBalance?.convertedFromType,
  );

  const handleDeletePermanent = async () => {
    if (!activeOpeningBalance) return;
    setSubmitting(true);
    setError(null);
    try {
      await deleteOpeningBalance(activeOpeningBalance.id, activeDb);
      setConfirmDeleteOpen(false);
      setRemovalChoiceStep(false);
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete opening balance.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseConversion = async () => {
    if (!activeOpeningBalance) return;
    setSubmitting(true);
    setError(null);
    try {
      await reverseOpeningBalanceConversion(activeOpeningBalance.id, activeDb);
      setRemovalChoiceStep(false);
      handleClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not reverse opening balance conversion.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const headerTitle = removalChoiceStep
    ? 'Remove Converted Opening Balance'
    : modeTab === 'convert' && confirmConversionStep
      ? 'Confirm Balance Conversion'
      : activeOpeningBalance
        ? 'Edit Opening Balance'
        : 'Set Opening Balance';

  return (
    <>
      <KeyboardAwareModal
        open={true}
        onClose={handleClose}
        labelledBy="opening-balance-title"
        variant="sheet"
        maxWidthClass="max-w-lg"
        formWrap={
          removalChoiceStep || (modeTab === 'convert' && confirmConversionStep)
            ? undefined
            : { onSubmit: (e) => void handleSubmitEntry(e) }
        }
        header={
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Wallet className="h-4 w-4" />
              </div>
              <h2
                id="opening-balance-title"
                className="min-w-0 truncate text-lg font-semibold text-slate-900 dark:text-slate-50"
              >
                {headerTitle}
              </h2>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close opening balance modal"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        }
        footer={
          removalChoiceStep ? (
            <div className="flex gap-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setError(null);
                  setRemovalChoiceStep(false);
                }}
                className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                Cancel
              </button>
            </div>
          ) : modeTab === 'convert' && confirmConversionStep ? (
            <div className="flex gap-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setError(null);
                  if (initialConversion) {
                    handleClose();
                  } else {
                    setConfirmConversionStep(false);
                  }
                }}
                className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {initialConversion ? 'Cancel' : 'Back'}
              </button>
              <button
                type="button"
                disabled={submitting || Boolean(activeOpeningBalance)}
                onClick={() => void handleConfirmConversion()}
                className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-60"
              >
                <Check className="h-4 w-4" />
                <span>{submitting ? 'Converting...' : 'Confirm Conversion'}</span>
              </button>
            </div>
          ) : (
            <div className="flex gap-2.5">
              {activeOpeningBalance && modeTab === 'entry' && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    if (isConvertedActive) {
                      setRemovalChoiceStep(true);
                    } else {
                      setConfirmDeleteOpen(true);
                    }
                  }}
                  aria-label="Delete opening balance"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3.5 text-sm font-semibold text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-60"
              >
                <Check className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Saving...'
                    : modeTab === 'convert'
                      ? 'Review Conversion'
                      : 'Save'}
                </span>
              </button>
            </div>
          )
        }
      >
        <div className="space-y-4">
          {removalChoiceStep && activeOpeningBalance ? (
            <div className="space-y-3 text-xs">
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-amber-800 dark:text-amber-200">
                <p className="font-semibold">
                  This opening balance was converted from an existing{' '}
                  {activeOpeningBalance.convertedFromType === 'income'
                    ? 'Other Income'
                    : 'Expense'}{' '}
                  record ({formatCurrency(activeOpeningBalance.amountMinor)}).
                </p>
                <p className="mt-1 text-[11px]">
                  Choose explicitly whether to restore the original entry or delete it permanently so your ledger stays accurate.
                </p>
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleReverseConversion()}
                className="w-full rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-left transition hover:bg-emerald-500/20 disabled:opacity-60"
              >
                <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
                  <RotateCcw className="h-4 w-4 shrink-0" />
                  <span>
                    Reverse Conversion (Restore Original{' '}
                    {activeOpeningBalance.convertedFromType === 'income'
                      ? 'Income'
                      : 'Expense'}
                    )
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Removes the opening balance and explicitly restores the original transaction to earned income / expenses without double-counting.
                </p>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDeletePermanent()}
                className="w-full rounded-2xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-left transition hover:bg-rose-500/20 disabled:opacity-60"
              >
                <div className="flex items-center gap-2 font-semibold text-rose-700 dark:text-rose-300">
                  <Trash2 className="h-4 w-4 shrink-0" />
                  <span>Delete Permanently (Keep Original Retired)</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Removes this opening balance ({formatCurrency(activeOpeningBalance.amountMinor)}). Available Cash becomes{' '}
                  {formatCurrency(currentAvailableMinor - activeOpeningBalance.amountMinor)}, and the original transaction remains retired.
                </p>
              </button>
            </div>
          ) : (
            <>
              {/* Switch between direct Opening Balance entry and safe record conversion when none active yet */}
              {!activeOpeningBalance && !initialConversion && !confirmConversionStep && (
            <div className="grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-800 dark:bg-slate-900/70">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setModeTab('entry');
                }}
                className={`min-h-[40px] rounded-xl px-3 text-xs font-semibold transition ${
                  modeTab === 'entry'
                    ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600'
                    : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                Enter New Balance
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setModeTab('convert');
                }}
                className={`min-h-[40px] rounded-xl px-3 text-xs font-semibold transition ${
                  modeTab === 'convert'
                    ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600'
                    : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                Convert Existing
              </button>
            </div>
          )}

          {modeTab === 'convert' && !confirmConversionStep && (
            <div className="space-y-2.5">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Select an existing Other Income or Expense entry to convert cleanly into your
                opening balance without double-counting:
              </p>

              {convertibleCandidates.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                  No existing Other Income or Expense entries available to convert.
                </div>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {convertibleCandidates.map((item) => {
                    const selected =
                      selectedSource?.record.id === item.record.id &&
                      selectedSource.sourceType === item.sourceType;
                    return (
                      <button
                        key={`${item.sourceType}:${item.record.id}`}
                        type="button"
                        onClick={() => handleSelectCandidate(item)}
                        className={`flex w-full items-center justify-between gap-2 rounded-2xl border p-3 text-left text-xs transition ${
                          selected
                            ? 'border-emerald-500 bg-emerald-500/10'
                            : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                item.sourceType === 'income'
                                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {item.sourceType === 'income' ? 'Other Income' : 'Expense'}
                            </span>
                            <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                              {item.record.remark}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            {formatLocalDateTime(item.record.occurredAt)}
                          </p>
                        </div>
                        <span className="tabular-nums shrink-0 font-bold text-slate-900 dark:text-slate-100">
                          {item.sourceType === 'income' ? '+' : '-'}
                          {formatCurrency(item.record.amountMinor)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {modeTab === 'convert' && confirmConversionStep && selectedSource && (
            <div className="space-y-3">
              {activeOpeningBalance && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                  An active opening balance ({formatCurrency(activeOpeningBalance.amountMinor)}) already exists. Delete it first before converting another record.
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Original Record Being Converted
                </p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-900 dark:text-slate-100">
                      {selectedSource.record.remark}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {selectedSource.sourceType === 'income' ? 'Other Income' : 'Personal Expense'} ·{' '}
                      {formatLocalDateTime(selectedSource.record.occurredAt)}
                    </p>
                  </div>
                  <span className="tabular-nums shrink-0 font-bold text-slate-900 dark:text-slate-100">
                    {selectedSource.sourceType === 'income' ? '+' : '-'}
                    {formatCurrency(selectedSource.record.amountMinor)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {!removalChoiceStep && (modeTab === 'entry' ||
            (modeTab === 'convert' && selectedSource)) && (
            <div className="space-y-3.5">
              {modeTab === 'convert' &&
                selectedSource?.sourceType === 'expense' && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                    <p className="font-medium text-slate-700 dark:text-slate-200">
                      How should this Expense conversion affect your starting cash?
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSign(1);
                          markDirty();
                        }}
                        className={`min-h-[38px] rounded-xl border px-2.5 text-[11px] font-semibold transition ${
                          sign === 1
                            ? 'border-emerald-500 bg-emerald-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                        }`}
                      >
                        Was Starting Cash (+ Surplus)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSign(-1);
                          markDirty();
                        }}
                        className={`min-h-[38px] rounded-xl border px-2.5 text-[11px] font-semibold transition ${
                          sign === -1
                            ? 'border-rose-500 bg-rose-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                        }`}
                      >
                        Was Starting Deficit (− Deficit)
                      </button>
                    </div>
                  </div>
                )}

              {/* Sign toggle + Amount Input */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="opening-balance-amount"
                    className="text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    Opening Cash Amount (LKR)
                  </label>
                  <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold dark:border-slate-800 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => {
                        setSign(1);
                        markDirty();
                      }}
                      className={`rounded-lg px-2.5 py-1 transition ${
                        sign === 1
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      + Surplus
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSign(-1);
                        markDirty();
                      }}
                      className={`rounded-lg px-2.5 py-1 transition ${
                        sign === -1
                          ? 'bg-rose-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      − Deficit
                    </button>
                  </div>
                </div>
                <input
                  id="opening-balance-amount"
                  type="text"
                  inputMode="decimal"
                  required={modeTab === 'entry' || confirmConversionStep}
                  placeholder="0.00"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    markDirty();
                  }}
                  className="tabular-nums min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base font-semibold text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="opening-balance-date"
                    className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    Effective Date & Time
                  </label>
                  <input
                    id="opening-balance-date"
                    type="datetime-local"
                    required
                    value={dateInput}
                    onChange={(e) => {
                      setDateInput(e.target.value);
                      markDirty();
                    }}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="opening-balance-remark"
                    className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    Remark (Optional)
                  </label>
                  <input
                    id="opening-balance-remark"
                    type="text"
                    placeholder="e.g., Previous month cash"
                    value={remark}
                    onChange={(e) => {
                      setRemark(e.target.value);
                      markDirty();
                    }}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              {/* Live Cash & Historical Report Effect Preview */}
              {!removalChoiceStep &&
                previewCashAfterMinor !== null &&
                proposedSignedMinor !== null && (
                  <div className="space-y-1.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-3.5 text-xs">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                      {modeTab === 'convert' ? 'Conversion Impact Preview' : 'Balance Preview'}
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300">
                        Current Available Cash
                      </span>
                      <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                        {formatCurrency(currentAvailableMinor)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300">
                        Resulting Available Cash
                      </span>
                      <span
                        className={`tabular-nums font-bold ${
                          previewCashAfterMinor >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatCurrency(previewCashAfterMinor)}
                      </span>
                    </div>

                    {modeTab === 'entry' && preEffectiveSummary.priorRecordCount > 0 && (
                      <div className="mt-1.5 space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-200">
                        <p className="flex items-start gap-1.5 font-medium">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            {preEffectiveSummary.priorRecordCount} recorded transactions before this date net to{' '}
                            <strong>{formatCurrency(preEffectiveSummary.priorNetCashMinor)}</strong>. Opening Balance is added as an initial cash injection alongside prior entries.
                          </span>
                        </p>
                        {preEffectiveSummary.priorNetCashMinor !== 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const targetMinusPrior =
                                proposedSignedMinor - preEffectiveSummary.priorNetCashMinor;
                              setSign(targetMinusPrior < 0 ? -1 : 1);
                              setAmountInput(
                                minorToInputValue(Math.abs(targetMinusPrior)),
                              );
                              markDirty();
                            }}
                            className="inline-flex min-h-[32px] items-center rounded-lg border border-amber-500/40 bg-white/80 px-2.5 text-[11px] font-semibold text-amber-900 transition hover:bg-white dark:bg-slate-900 dark:text-amber-200"
                          >
                            Match {formatCurrency(proposedSignedMinor)} Actual Cash at Date (Avoid Double-Counting)
                          </button>
                        )}
                      </div>
                    )}

                    {modeTab === 'convert' &&
                      selectedSource &&
                      sourceMonthReportImpact && (
                        <div className="mt-1 space-y-1 border-t border-emerald-500/15 pt-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                          <div className="flex items-center justify-between gap-2">
                            <span>
                              {selectedSource.sourceType === 'income'
                                ? 'Earned Other Income'
                                : 'Personal Expenses'}
                            </span>
                            <span className="tabular-nums font-semibold">
                              {formatCurrency(
                                selectedSource.sourceType === 'income'
                                  ? sourceMonthReportImpact.beforeIncome
                                  : sourceMonthReportImpact.beforeExpense,
                              )}{' '}
                              →{' '}
                              {formatCurrency(
                                selectedSource.sourceType === 'income'
                                  ? sourceMonthReportImpact.afterIncome
                                  : sourceMonthReportImpact.afterExpense,
                              )}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span>Net Monthly Earnings</span>
                            <span className="tabular-nums font-semibold">
                              {formatCurrency(sourceMonthReportImpact.beforeEarnings, {
                                showSign: true,
                              })}{' '}
                              →{' '}
                              {formatCurrency(sourceMonthReportImpact.afterEarnings, {
                                showSign: true,
                              })}
                            </span>
                          </div>
                          <p className="flex items-center gap-1.5 font-medium">
                            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                            <span>
                              {selectedSource.sourceType === 'income'
                                ? `Removes ${formatCurrency(selectedSource.record.amountMinor)} from earned Other Income & Monthly Earnings.`
                                : `Removes ${formatCurrency(selectedSource.record.amountMinor)} from Personal Expenses & Monthly Earnings.`}
                            </span>
                          </p>
                          <p className="text-slate-500 dark:text-slate-400">
                            Original record and converted opening balance are updated atomically so they can never be counted twice.
                          </p>
                        </div>
                      )}
                    {modeTab === 'entry' && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Opening balance acts as your initial cash baseline and is never counted as earned income or trading profit.
                      </p>
                    )}
                  </div>
                )}
            </div>
          )}
            </>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400"
            >
              {error}
            </p>
          )}
        </div>
      </KeyboardAwareModal>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete Opening Balance?"
        description="This will remove the starting opening balance and recalculate available cash from your remaining transactions."
        confirmLabel="Delete"
        destructive={true}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void handleDeletePermanent()}
      />
    </>
  );
}
