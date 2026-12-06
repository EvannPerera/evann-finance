import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Info, Repeat, X } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import {
  executeAccountTrade,
  type FundingAllocationInput,
} from '../../db/database';
import {
  computeTradeFinancials,
  getAccountFundingBreakdown,
} from '../../lib/calculations';
import { formatCurrency, parseCurrencyInput } from '../../lib/currency';
import {
  fromLocalDateTimeInputValue,
  toLocalDateTimeInputValue,
} from '../../lib/dates';
import type {
  FundingSource,
  TradeCashMode,
} from '../../types/finance';
import {
  FundingAllocationFields,
  type SelectableLoanOption,
} from './FundingAllocationFields';
import { KeyboardAwareModal } from './KeyboardAwareModal';

export function TradeAccountModal() {
  const {
    activeDb,
    modal,
    setModal,
    setHasUnsavedChanges,
    loanSummaries,
    accountFundingAllocations,
    loans,
  } = useFinance();

  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [incomingRemark, setIncomingRemark] = useState('');
  const [tradeMode, setTradeMode] = useState<TradeCashMode>('direct_exchange');
  const [cashAmount, setCashAmount] = useState('');
  const [extraFundingSource, setExtraFundingSource] =
    useState<FundingSource>('personal');
  const [selectedAllocations, setSelectedAllocations] = useState<
    Record<string, string>
  >({});
  const [estimatedValue, setEstimatedValue] = useState('');
  const [notes, setNotes] = useState('');
  const [tradedAtInput, setTradedAtInput] = useState(() =>
    toLocalDateTimeInputValue(new Date()),
  );
  const [tradedAtEdited, setTradedAtEdited] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const account = modal?.type === 'trade_account' ? modal.account : null;

  useEffect(() => {
    if (modal?.type !== 'trade_account') return;
    setStep('form');
    setIncomingRemark('');
    setTradeMode('direct_exchange');
    setCashAmount('');
    setExtraFundingSource('personal');
    setSelectedAllocations({});
    setEstimatedValue('');
    setNotes('');
    setTradedAtInput(toLocalDateTimeInputValue(new Date()));
    setTradedAtEdited(false);
    setError(null);
    setSubmitting(false);
  }, [modal]);

  const outgoingBreakdown = useMemo(() => {
    if (!account) return null;
    return getAccountFundingBreakdown(account, accountFundingAllocations, loans);
  }, [account, accountFundingAllocations, loans]);

  const tradedIso = useMemo(() => {
    if (!tradedAtEdited && account) {
      return new Date(
        Math.max(Date.now(), new Date(account.purchasedAt).getTime()),
      ).toISOString();
    }
    return fromLocalDateTimeInputValue(tradedAtInput);
  }, [tradedAtEdited, tradedAtInput, account]);

  const selectableLoanOptions: SelectableLoanOption[] = useMemo(() => {
    const tradeMs = tradedIso ? new Date(tradedIso).getTime() : Date.now();
    return loanSummaries
      .filter((s) => {
        if (s.availableMinor <= 0) return false;
        return new Date(s.loan.borrowedAt).getTime() <= tradeMs;
      })
      .map((summary) => ({
        summary,
        maxAvailableMinor: summary.availableMinor,
      }));
  }, [loanSummaries, tradedIso]);

  const parsedCash = useMemo(() => {
    if (tradeMode === 'direct_exchange') {
      return { ok: true as const, valueMinor: 0, error: '' };
    }
    return parseCurrencyInput(cashAmount);
  }, [tradeMode, cashAmount]);

  const parsedEstimated = useMemo(() => {
    if (!estimatedValue.trim()) {
      return { ok: true as const, valueMinor: null as number | null };
    }
    const parsed = parseCurrencyInput(estimatedValue, { allowZero: true });
    if (!parsed.ok) return { ok: false as const, valueMinor: null };
    return { ok: true as const, valueMinor: parsed.valueMinor };
  }, [estimatedValue]);

  const extraBorrowedMinor = useMemo(() => {
    if (tradeMode !== 'pay_cash' || extraFundingSource === 'personal') return 0;
    let total = 0;
    for (const raw of Object.values(selectedAllocations)) {
      const parsed = parseCurrencyInput(raw);
      if (parsed.ok) total += parsed.valueMinor;
    }
    return total;
  }, [tradeMode, extraFundingSource, selectedAllocations]);

  const livePreview = useMemo(() => {
    if (!account) return null;
    const cashMinor = parsedCash.ok ? parsedCash.valueMinor : 0;
    const cashReceivedMinor = tradeMode === 'receive_cash' ? cashMinor : 0;
    const cashPaidMinor = tradeMode === 'pay_cash' ? cashMinor : 0;

    return computeTradeFinancials({
      outgoingCarryingCostMinor: account.purchaseAmountMinor,
      outgoingBorrowedMinor: account.carryingBorrowedMinor ?? 0,
      cashReceivedMinor,
      cashPaidMinor,
      extraBorrowedMinor,
    });
  }, [account, parsedCash, tradeMode, extraBorrowedMinor]);

  if (!account) {
    return null;
  }

  const markDirty = () => setHasUnsavedChanges(true);

  const handleClose = () => {
    setHasUnsavedChanges(false);
    setModal(null);
  };

  const buildValidatedAllocations = (): FundingAllocationInput[] => {
    if (tradeMode !== 'pay_cash' || extraFundingSource === 'personal') return [];
    const entries = Object.entries(selectedAllocations);
    if (entries.length === 0) {
      throw new Error('Select at least one loan for borrowed or mixed extra cash.');
    }
    const result: FundingAllocationInput[] = [];
    for (const [loanId, raw] of entries) {
      const parsed = parseCurrencyInput(raw);
      if (!parsed.ok) {
        const lender =
          loanSummaries.find((s) => s.loan.id === loanId)?.loan.lenderName ?? 'loan';
        throw new Error(`Invalid allocation for ${lender}: ${parsed.error}`);
      }
      result.push({ loanId, amountMinor: parsed.valueMinor });
    }
    return result;
  };

  const validateAndBuildPayload = () => {
    if (!incomingRemark.trim()) {
      throw new Error('Incoming account title is required.');
    }
    if (!tradedIso) {
      throw new Error('Enter a valid trade date and time.');
    }
    if (new Date(tradedIso).getTime() < new Date(account.purchasedAt).getTime()) {
      throw new Error('Trade date cannot precede outgoing account acquisition date.');
    }
    if (!parsedCash.ok) {
      throw new Error(parsedCash.error || 'Enter a valid cash amount.');
    }
    if (tradeMode !== 'direct_exchange' && parsedCash.valueMinor <= 0) {
      throw new Error(
        tradeMode === 'receive_cash'
          ? 'Cash received must be greater than zero.'
          : 'Additional cash paid must be greater than zero.',
      );
    }
    if (!parsedEstimated.ok) {
      throw new Error('Estimated incoming value must be zero or a valid positive amount.');
    }

    const extraAllocations = buildValidatedAllocations();
    const totalBorrowedExtra = extraAllocations.reduce(
      (s, a) => s + a.amountMinor,
      0,
    );
    if (tradeMode === 'pay_cash') {
      if (
        extraFundingSource === 'borrowed' &&
        totalBorrowedExtra !== parsedCash.valueMinor
      ) {
        throw new Error(
          `Borrowed funding (${formatCurrency(totalBorrowedExtra)}) must equal extra cash paid (${formatCurrency(parsedCash.valueMinor)}).`,
        );
      }
      if (
        extraFundingSource === 'mixed' &&
        (totalBorrowedExtra <= 0 || totalBorrowedExtra >= parsedCash.valueMinor)
      ) {
        throw new Error(
          'Mixed funding must allocate strictly between LKR 0.01 and the full extra cash paid.',
        );
      }
    }

    return {
      outgoingAccountId: account.id,
      incomingRemark: incomingRemark.trim(),
      tradeMode,
      cashAmountMinor: parsedCash.valueMinor,
      extraFundingSource: tradeMode === 'pay_cash' ? extraFundingSource : 'personal',
      extraFundingAllocations: extraAllocations,
      estimatedIncomingValueMinor: parsedEstimated.valueMinor,
      notes: notes.trim(),
      tradedAt: tradedIso,
    };
  };

  const handleContinueToReview = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      validateAndBuildPayload();
      setStep('confirm');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check trade inputs.');
    }
  };

  const handleConfirmExecute = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const payload = validateAndBuildPayload();
      await executeAccountTrade(payload, activeDb);
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record trade.');
    } finally {
      setSubmitting(false);
    }
  };

  const modeButtons: Array<{ id: TradeCashMode; label: string }> = [
    { id: 'receive_cash', label: 'Receive Cash' },
    { id: 'pay_cash', label: 'Pay Extra' },
    { id: 'direct_exchange', label: 'Direct Swap' },
  ];

  return (
    <KeyboardAwareModal
      open={true}
      onClose={handleClose}
      labelledBy="trade-account-title"
      variant="sheet"
      maxWidthClass="max-w-lg"
      formWrap={step === 'form' ? { onSubmit: handleContinueToReview } : undefined}
      header={
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-600 dark:text-cyan-400">
              <Repeat className="h-4 w-4" />
            </div>
            <h2
              id="trade-account-title"
              className="min-w-0 truncate text-lg font-semibold text-slate-900 dark:text-slate-50"
            >
              {step === 'form' ? 'Trade CODM Account' : 'Review & Confirm Trade'}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close trade modal"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      }
      footer={
        step === 'form' ? (
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-cyan-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-500 active:scale-[0.98]"
            >
              <span>Review Trade</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('form');
              }}
              disabled={submitting}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Edit</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConfirmExecute()}
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-60"
            >
              <Check className="h-4 w-4" />
              <span>{submitting ? 'Executing...' : 'Confirm Trade'}</span>
            </button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {/* Outgoing Account Summary */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Trading Out
              </p>
              <p className="mt-0.5 truncate text-sm font-bold text-slate-900 dark:text-slate-100">
                {account.remark}
              </p>
            </div>
            <span className="tabular-nums shrink-0 rounded-xl bg-white px-2.5 py-1 text-xs font-bold text-slate-800 shadow-xs dark:bg-slate-800 dark:text-slate-100">
              Cost: {formatCurrency(account.purchaseAmountMinor)}
            </span>
          </div>
          {outgoingBreakdown && outgoingBreakdown.borrowedMinor > 0 && (
            <p className="mt-2 rounded-xl bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-700 dark:text-sky-300">
              Carries {formatCurrency(outgoingBreakdown.borrowedMinor)} loan-funded +{' '}
              {formatCurrency(outgoingBreakdown.personalMinor)} personal exposure. Original loans
              stay unchanged and must still be repaid normally.
            </p>
          )}
        </div>

        {step === 'form' ? (
          <>
            {/* Incoming Account Title */}
            <div>
              <label
                htmlFor="trade-incoming-remark"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                Incoming Account Title
              </label>
              <input
                id="trade-incoming-remark"
                type="text"
                required
                placeholder="e.g., Mythic Krig + Ghost Azrael"
                value={incomingRemark}
                onChange={(e) => {
                  setIncomingRemark(e.target.value);
                  markDirty();
                }}
                className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>

            {/* Cash Direction Selector */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Cash Difference
              </span>
              <div
                role="radiogroup"
                aria-label="Trade Cash Difference"
                className="grid grid-cols-3 gap-1 rounded-2xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-800 dark:bg-slate-900/70"
              >
                {modeButtons.map((btn) => {
                  const active = tradeMode === btn.id;
                  return (
                    <button
                      key={btn.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setTradeMode(btn.id);
                        if (btn.id !== 'pay_cash') {
                          setExtraFundingSource('personal');
                          setSelectedAllocations({});
                        }
                        if (btn.id === 'direct_exchange') {
                          setCashAmount('');
                        }
                        markDirty();
                      }}
                      className={`min-h-[42px] rounded-xl px-2 text-xs font-semibold transition ${
                        active
                          ? 'bg-slate-900 text-white shadow-xs dark:bg-cyan-600'
                          : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {btn.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {tradeMode !== 'direct_exchange' && (
              <div>
                <label
                  htmlFor="trade-cash-amount"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  {tradeMode === 'receive_cash'
                    ? 'Cash Received From Buyer (LKR)'
                    : 'Additional Cash Paid (LKR)'}
                </label>
                <input
                  id="trade-cash-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="0.00"
                  value={cashAmount}
                  onChange={(e) => {
                    setCashAmount(e.target.value);
                    markDirty();
                  }}
                  className="tabular-nums min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base font-semibold text-slate-900 placeholder:text-slate-400 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            )}

            {tradeMode === 'pay_cash' && (
              <FundingAllocationFields
                sourceLabel="Extra Cash Funding Source"
                fundingSource={extraFundingSource}
                onChangeFundingSource={(next) => {
                  setExtraFundingSource(next);
                  if (next === 'personal') {
                    setSelectedAllocations({});
                  }
                  markDirty();
                }}
                purchaseAmountMinor={parsedCash.ok ? parsedCash.valueMinor : null}
                loanOptions={selectableLoanOptions}
                selectedAllocations={selectedAllocations}
                onToggleLoan={(loanId, enabled) => {
                  setSelectedAllocations((prev) => {
                    const next = { ...prev };
                    if (enabled) {
                      if (!(loanId in next)) next[loanId] = '';
                    } else {
                      delete next[loanId];
                    }
                    return next;
                  });
                  markDirty();
                }}
                onChangeAllocation={(loanId, rawVal) => {
                  setSelectedAllocations((prev) => ({
                    ...prev,
                    [loanId]: rawVal,
                  }));
                  markDirty();
                }}
              />
            )}

            {/* Live Financial Accounting Preview */}
            {livePreview && (
              <div className="space-y-1.5 rounded-2xl border border-cyan-500/25 bg-cyan-500/5 p-3.5 text-xs">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-cyan-700 dark:text-cyan-300">
                  Live Trade Accounting Preview
                </p>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-300">
                    New Carrying Cost
                  </span>
                  <span className="tabular-nums font-bold text-slate-900 dark:text-slate-100">
                    {formatCurrency(livePreview.incomingCarryingCostMinor)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-300">
                    Realized Profit Now
                  </span>
                  <span
                    className={`tabular-nums font-bold ${
                      livePreview.realizedProfitMinor > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {formatCurrency(livePreview.realizedProfitMinor, { showSign: true })}
                  </span>
                </div>
                {livePreview.incomingCarryingCostMinor > 0 && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>Remaining Cost Mix</span>
                    <span className="tabular-nums">
                      Personal {formatCurrency(livePreview.nextPersonalMinor)} · Loan{' '}
                      {formatCurrency(livePreview.nextBorrowedMinor)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Optional Estimated Value, Notes & Timestamp */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="trade-estimated-value"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Est. Value of Received Account (Optional)
                </label>
                <input
                  id="trade-estimated-value"
                  type="text"
                  inputMode="decimal"
                  placeholder="Optional reference LKR"
                  value={estimatedValue}
                  onChange={(e) => {
                    setEstimatedValue(e.target.value);
                    markDirty();
                  }}
                  className="tabular-nums min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label
                  htmlFor="trade-date-input"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Trade Date & Time
                </label>
                <input
                  id="trade-date-input"
                  type="datetime-local"
                  required
                  value={tradedAtInput}
                  onChange={(e) => {
                    setTradedAtInput(e.target.value);
                    setTradedAtEdited(true);
                    markDirty();
                  }}
                  className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="trade-notes"
                className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
              >
                Notes (Optional)
              </label>
              <input
                id="trade-notes"
                type="text"
                placeholder="Swap partner, UID, or deal details..."
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                  markDirty();
                }}
                className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>

            <p className="flex items-start gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>
                Estimated market values are informational only. Profit is recognized solely from
                net cash recovered above cost.
              </span>
            </p>
          </>
        ) : (
          livePreview && (
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Incoming Account</span>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {incomingRemark.trim()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Cash Impact</span>
                <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  {tradeMode === 'receive_cash'
                    ? `+${formatCurrency(parsedCash.ok ? parsedCash.valueMinor : 0)} received`
                    : tradeMode === 'pay_cash'
                      ? `-${formatCurrency(parsedCash.ok ? parsedCash.valueMinor : 0)} paid (${extraFundingSource})`
                      : 'Direct exchange (LKR 0.00)'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-2.5 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300">
                  Carried Cost (Old → New)
                </span>
                <span className="tabular-nums font-bold text-slate-900 dark:text-slate-100">
                  {formatCurrency(account.purchaseAmountMinor)} →{' '}
                  {formatCurrency(livePreview.incomingCarryingCostMinor)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-300">
                  Realized Trade Profit
                </span>
                <span
                  className={`tabular-nums font-bold ${
                    livePreview.realizedProfitMinor > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {formatCurrency(livePreview.realizedProfitMinor, { showSign: true })}
                </span>
              </div>
              {parsedEstimated.valueMinor !== null && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    Reference Market Value
                  </span>
                  <span className="tabular-nums font-medium text-slate-700 dark:text-slate-300">
                    {formatCurrency(parsedEstimated.valueMinor)}
                  </span>
                </div>
              )}
              {notes.trim() && (
                <div className="rounded-xl bg-white p-2.5 text-[11px] text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                  Note: {notes.trim()}
                </div>
              )}
            </div>
          )
        )}

        {error && (
          <p
            role="alert"
            className="rounded-2xl bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-400"
          >
            {error}
          </p>
        )}
      </div>
    </KeyboardAwareModal>
  );
}
