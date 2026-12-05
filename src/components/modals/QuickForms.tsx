import React, { useEffect, useState } from 'react';
import { Calendar, Check, X } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import {
  createAccount,
  createExpense,
  createOtherIncome,
  createResoldAccount,
  markAccountSold,
  updateAccount,
  updateExpense,
  updateOtherIncome,
} from '../../db/database';
import { isResoldAccount } from '../../lib/calculations';
import { formatCurrency, minorToInputValue, parseCurrencyInput } from '../../lib/currency';
import { fromLocalDateTimeInputValue, toLocalDateTimeInputValue } from '../../lib/dates';
import { KeyboardAwareModal } from './KeyboardAwareModal';

const EXPENSE_SUGGESTIONS = [
  'Fuel',
  'Gym fees',
  'Food',
  'Party',
  'Shopping',
  'Subscriptions',
];

export function QuickForms() {
  const { modal, setModal, setHasUnsavedChanges } = useFinance();

  const [remark, setRemark] = useState('');
  const [amount, setAmount] = useState('');
  const [sellingAmount, setSellingAmount] = useState('');
  const [dateInput, setDateInput] = useState('');
  const [soldDateInput, setSoldDateInput] = useState('');
  const [showDateOverride, setShowDateOverride] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setError(null);
    setSubmitting(false);
    setShowDateOverride(false);

    if (!modal || modal.type === 'settings') {
      setHasUnsavedChanges(false);
      return;
    }

    const nowStr = toLocalDateTimeInputValue(new Date());

    if (
      modal.type === 'buy_account' ||
      modal.type === 'resell_account' ||
      modal.type === 'add_expense' ||
      modal.type === 'add_income'
    ) {
      setRemark('');
      setAmount('');
      setSellingAmount('');
      setDateInput(nowStr);
      setSoldDateInput(nowStr);
    } else if (modal.type === 'sell_account') {
      setRemark(modal.account.remark);
      setAmount(minorToInputValue(modal.account.purchaseAmountMinor));
      setSellingAmount('');
      setSoldDateInput(nowStr);
    } else if (modal.type === 'edit_account') {
      setRemark(modal.account.remark);
      setAmount(minorToInputValue(modal.account.purchaseAmountMinor));
      setDateInput(toLocalDateTimeInputValue(modal.account.purchasedAt));
      setSellingAmount(
        modal.account.sellingAmountMinor !== null
          ? minorToInputValue(modal.account.sellingAmountMinor)
          : '',
      );
      setSoldDateInput(
        modal.account.soldAt ? toLocalDateTimeInputValue(modal.account.soldAt) : nowStr,
      );
      setShowDateOverride(true);
    } else if (modal.type === 'edit_expense') {
      setRemark(modal.expense.remark);
      setAmount(minorToInputValue(modal.expense.amountMinor));
      setDateInput(toLocalDateTimeInputValue(modal.expense.occurredAt));
      setShowDateOverride(true);
    } else if (modal.type === 'edit_income') {
      setRemark(modal.income.remark);
      setAmount(minorToInputValue(modal.income.amountMinor));
      setDateInput(toLocalDateTimeInputValue(modal.income.occurredAt));
      setShowDateOverride(true);
    }
  }, [modal, setHasUnsavedChanges]);

  if (!modal || modal.type === 'settings') {
    return null;
  }

  const editingResold =
    modal.type === 'edit_account' && isResoldAccount(modal.account);
  const isResellFlow = modal.type === 'resell_account' || editingResold;

  const markDirty = () => setHasUnsavedChanges(true);

  const handleClose = () => {
    setHasUnsavedChanges(false);
    setModal(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    try {
      setSubmitting(true);

      if (modal.type === 'buy_account') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);

        let purchasedAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) throw new Error('Enter a valid purchase date and time.');
          purchasedAt = iso;
        }
        await createAccount({
          remark,
          purchaseAmountMinor: parsed.valueMinor,
          purchasedAt,
        });
      } else if (modal.type === 'resell_account') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsedSupplier = parseCurrencyInput(amount);
        if (!parsedSupplier.ok) throw new Error(parsedSupplier.error);
        const parsedSell = parseCurrencyInput(sellingAmount);
        if (!parsedSell.ok) throw new Error(parsedSell.error);

        let occurredAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) throw new Error('Enter a valid date and time.');
          occurredAt = iso;
        }
        await createResoldAccount({
          remark,
          supplierCostMinor: parsedSupplier.valueMinor,
          sellingPriceMinor: parsedSell.valueMinor,
          occurredAt,
        });
      } else if (modal.type === 'sell_account') {
        const parsed = parseCurrencyInput(sellingAmount);
        if (!parsed.ok) throw new Error(parsed.error);

        let soldAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(soldDateInput);
          if (!iso) throw new Error('Enter a valid selling date and time.');
          soldAt = iso;
        }
        await markAccountSold({
          id: modal.account.id,
          sellingAmountMinor: parsed.valueMinor,
          soldAt,
        });
      } else if (modal.type === 'edit_account') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsedPurchase = parseCurrencyInput(amount);
        if (!parsedPurchase.ok) throw new Error(parsedPurchase.error);
        const purchasedIso = fromLocalDateTimeInputValue(dateInput);
        if (!purchasedIso) {
          throw new Error(
            editingResold ? 'Enter a valid date and time.' : 'Enter a valid purchase date and time.',
          );
        }

        let sellingMinor: number | null = null;
        let soldIso: string | null = null;
        if (editingResold || modal.account.status === 'sold') {
          const parsedSell = parseCurrencyInput(sellingAmount);
          if (!parsedSell.ok) throw new Error(parsedSell.error);
          sellingMinor = parsedSell.valueMinor;
          if (editingResold) {
            soldIso = purchasedIso;
          } else {
            soldIso = fromLocalDateTimeInputValue(soldDateInput);
            if (!soldIso) throw new Error('Enter a valid selling date and time.');
          }
        }

        await updateAccount({
          id: modal.account.id,
          remark,
          purchaseAmountMinor: parsedPurchase.valueMinor,
          purchasedAt: purchasedIso,
          sellingAmountMinor: sellingMinor,
          soldAt: soldIso,
        });
      } else if (modal.type === 'add_expense') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);
        let occurredAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) throw new Error('Enter a valid date and time.');
          occurredAt = iso;
        }
        await createExpense({
          remark,
          amountMinor: parsed.valueMinor,
          occurredAt,
        });
      } else if (modal.type === 'edit_expense') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);
        const occurredIso = fromLocalDateTimeInputValue(dateInput);
        if (!occurredIso) throw new Error('Enter a valid date and time.');
        await updateExpense({
          id: modal.expense.id,
          remark,
          amountMinor: parsed.valueMinor,
          occurredAt: occurredIso,
        });
      } else if (modal.type === 'add_income') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);
        let occurredAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) throw new Error('Enter a valid date and time.');
          occurredAt = iso;
        }
        await createOtherIncome({
          remark,
          amountMinor: parsed.valueMinor,
          occurredAt,
        });
      } else if (modal.type === 'edit_income') {
        if (!remark.trim()) throw new Error('Remark is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);
        const occurredIso = fromLocalDateTimeInputValue(dateInput);
        if (!occurredIso) throw new Error('Enter a valid date and time.');
        await updateOtherIncome({
          id: modal.income.id,
          remark,
          amountMinor: parsed.valueMinor,
          occurredAt: occurredIso,
        });
      }

      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save record.');
    } finally {
      setSubmitting(false);
    }
  };

  const titleMap: Record<Exclude<typeof modal.type, 'settings'>, string> = {
    buy_account: 'Buy CODM Account',
    resell_account: 'Resell CODM Account',
    sell_account: 'Mark Account as Sold',
    edit_account: editingResold ? 'Edit Resold Account' : 'Edit CODM Account',
    add_expense: 'Add Expense',
    edit_expense: 'Edit Expense',
    add_income: 'Add Other Income',
    edit_income: 'Edit Other Income',
  };

  const parsedCost = isResellFlow ? parseCurrencyInput(amount) : null;
  const parsedSell =
    modal.type === 'sell_account' ||
    isResellFlow ||
    (modal.type === 'edit_account' && modal.account.status === 'sold')
      ? parseCurrencyInput(sellingAmount)
      : null;

  let liveProfitMinor: number | null = null;
  if (modal.type === 'sell_account' && parsedSell?.ok) {
    liveProfitMinor = parsedSell.valueMinor - modal.account.purchaseAmountMinor;
  } else if (isResellFlow && parsedCost?.ok && parsedSell?.ok) {
    liveProfitMinor = parsedSell.valueMinor - parsedCost.valueMinor;
  }

  return (
    <KeyboardAwareModal
      open={true}
      onClose={handleClose}
      labelledBy="quick-form-title"
      variant="sheet"
      maxWidthClass="max-w-lg"
      formWrap={{ onSubmit: (e) => void handleSubmit(e) }}
      header={
        <div className="flex items-center justify-between gap-2">
          <h2
            id="quick-form-title"
            className="min-w-0 truncate text-lg font-semibold text-slate-900 dark:text-slate-50"
          >
            {titleMap[modal.type]}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close modal"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      }
      footer={
        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            <span>{submitting ? 'Saving...' : 'Save'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {modal.type === 'sell_account' ? (
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Account
            </p>
            <p className="mt-0.5 break-words text-sm font-semibold text-slate-900 dark:text-slate-100">
              {modal.account.remark}
            </p>
            <p className="tabular-nums mt-1 text-xs text-slate-500 dark:text-slate-400">
              Purchase Cost: {formatCurrency(modal.account.purchaseAmountMinor)}
            </p>
          </div>
        ) : (
          <div>
            <label
              htmlFor="field-remark"
              className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              Remark
            </label>
            <input
              id="field-remark"
              type="text"
              autoFocus
              required
              placeholder={
                modal.type === 'buy_account' || modal.type === 'edit_account'
                  ? 'e.g. Mythic Ghost Lv150'
                  : modal.type === 'resell_account'
                    ? 'e.g. Mythic BP Account Resale'
                    : modal.type === 'add_expense' || modal.type === 'edit_expense'
                      ? 'e.g. Fuel, Food, Gym fees'
                      : 'e.g. Freelance, Bonus, Refund'
              }
              value={remark}
              onChange={(e) => {
                setRemark(e.target.value);
                markDirty();
              }}
              className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />

            {modal.type === 'add_expense' && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {EXPENSE_SUGGESTIONS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      setRemark(chip);
                      markDirty();
                    }}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                      remark === chip
                        ? 'bg-rose-500 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}

            {modal.type === 'add_income' && (
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                CODM account sales are recorded separately via Accounts and are not duplicated here.
              </p>
            )}
          </div>
        )}

        {modal.type !== 'sell_account' && (
          <div>
            <label
              htmlFor="field-amount"
              className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              {isResellFlow
                ? 'Supplier Cost (LKR)'
                : modal.type === 'buy_account' || modal.type === 'edit_account'
                  ? 'Purchase Amount (LKR)'
                  : 'Amount (LKR)'}
            </label>
            <input
              id="field-amount"
              type="text"
              inputMode="decimal"
              required
              placeholder="0.00"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                markDirty();
              }}
              className="tabular-nums min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base font-semibold text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        )}

        {(modal.type === 'sell_account' ||
          isResellFlow ||
          (modal.type === 'edit_account' && modal.account.status === 'sold')) && (
          <div>
            <label
              htmlFor="field-selling-amount"
              className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              {isResellFlow ? 'Selling Price (LKR)' : 'Selling Amount (LKR)'}
            </label>
            <input
              id="field-selling-amount"
              type="text"
              inputMode="decimal"
              autoFocus={modal.type === 'sell_account'}
              required
              placeholder="0.00"
              value={sellingAmount}
              onChange={(e) => {
                setSellingAmount(e.target.value);
                markDirty();
              }}
              className="tabular-nums min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base font-semibold text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />

            {liveProfitMinor !== null && (
              <div className="mt-2 space-y-1 rounded-xl bg-slate-100 px-3 py-2 text-xs dark:bg-slate-800/70">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-300">
                    {isResellFlow ? 'Profit / Loss' : 'Estimated Profit / Loss'}
                  </span>
                  <span
                    className={`tabular-nums font-semibold ${
                      liveProfitMinor >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {formatCurrency(liveProfitMinor, { showSign: true })}
                  </span>
                </div>
                {isResellFlow && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Personal investment: LKR 0
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {!showDateOverride &&
          (modal.type === 'buy_account' ||
            modal.type === 'resell_account' ||
            modal.type === 'sell_account' ||
            modal.type === 'add_expense' ||
            modal.type === 'add_income') && (
            <button
              type="button"
              onClick={() => setShowDateOverride(true)}
              className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-medium text-slate-500 transition hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>Adjust date & time (defaults to now)</span>
            </button>
          )}

        {showDateOverride && (
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
            {modal.type !== 'sell_account' && (
              <div>
                <label
                  htmlFor="field-date"
                  className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  {isResellFlow
                    ? 'Transaction Date & Time'
                    : modal.type === 'buy_account' || modal.type === 'edit_account'
                      ? 'Purchase Date & Time'
                      : 'Date & Time'}
                </label>
                <input
                  id="field-date"
                  type="datetime-local"
                  value={dateInput}
                  onChange={(e) => {
                    setDateInput(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            )}

            {(modal.type === 'sell_account' ||
              (modal.type === 'edit_account' &&
                !editingResold &&
                modal.account.status === 'sold')) && (
              <div>
                <label
                  htmlFor="field-sold-date"
                  className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Selling Date & Time
                </label>
                <input
                  id="field-sold-date"
                  type="datetime-local"
                  value={soldDateInput}
                  onChange={(e) => {
                    setSoldDateInput(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            )}
          </div>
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
  );
}
