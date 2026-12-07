import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Check, X } from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import {
  createAccount,
  createExpense,
  createLoan,
  createLoanRepayment,
  createOtherIncome,
  createResoldAccount,
  markAccountSold,
  updateAccount,
  updateExpense,
  updateLoan,
  updateLoanRepayment,
  updateOtherIncome,
  type FundingAllocationInput,
} from '../../db/database';
import {
  isResoldAccount,
  isTradeInAccount,
  isTradedAccount,
} from '../../lib/calculations';
import { formatCurrency, minorToInputValue, parseCurrencyInput } from '../../lib/currency';
import { fromLocalDateTimeInputValue, toLocalDateTimeInputValue } from '../../lib/dates';
import type { FundingSource, LoanRepaymentFundingMode } from '../../types/finance';
import {
  FundingAllocationFields,
  type SelectableLoanOption,
} from './FundingAllocationFields';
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
  const {
    modal,
    setModal,
    setHasUnsavedChanges,
    loanSummaries,
    accountFundingAllocations,
    activeOpeningBalance,
  } = useFinance();

  const [lenderName, setLenderName] = useState('');
  const [remark, setRemark] = useState('');
  const [amount, setAmount] = useState('');
  const [sellingAmount, setSellingAmount] = useState('');
  const [dueDateInput, setDueDateInput] = useState('');
  const [dateInput, setDateInput] = useState('');
  const [soldDateInput, setSoldDateInput] = useState('');
  const [showDateOverride, setShowDateOverride] = useState(false);

  // Loan repayment state
  const [selectedLoanId, setSelectedLoanId] = useState('');
  const [repayFundingMode, setRepayFundingMode] =
    useState<LoanRepaymentFundingMode>('other');
  const [repayUnusedAmount, setRepayUnusedAmount] = useState('');

  // CODM purchase funding state
  const [fundingSource, setFundingSource] = useState<FundingSource>('personal');
  const [selectedAllocations, setSelectedAllocations] = useState<Record<string, string>>(
    {},
  );

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setError(null);
    setSubmitting(false);
    setShowDateOverride(false);

    if (
      !modal ||
      modal.type === 'settings' ||
      modal.type === 'trade_account' ||
      modal.type === 'trade_history' ||
      modal.type === 'opening_balance'
    ) {
      setHasUnsavedChanges(false);
      return;
    }

    const nowStr = toLocalDateTimeInputValue(new Date());

    if (
      modal.type === 'buy_account' ||
      modal.type === 'resell_account' ||
      modal.type === 'add_expense' ||
      modal.type === 'add_income' ||
      modal.type === 'take_loan'
    ) {
      setLenderName('');
      setRemark('');
      setAmount('');
      setSellingAmount('');
      setDueDateInput('');
      setDateInput(nowStr);
      setSoldDateInput(nowStr);
      setFundingSource('personal');
      setSelectedAllocations({});
    } else if (modal.type === 'repay_loan') {
      const outstanding = loanSummaries.filter((s) => s.outstandingMinor > 0);
      const preferred =
        modal.loanId && outstanding.some((s) => s.loan.id === modal.loanId)
          ? modal.loanId
          : (outstanding[0]?.loan.id ?? '');
      setSelectedLoanId(preferred);
      setAmount('');
      setRemark('');
      setRepayFundingMode('other');
      setRepayUnusedAmount('');
      setDateInput(nowStr);
    } else if (modal.type === 'edit_loan') {
      setLenderName(modal.loan.lenderName);
      setAmount(minorToInputValue(modal.loan.principalAmountMinor));
      setRemark(modal.loan.remark);
      setDueDateInput(modal.loan.dueDate ?? '');
      setDateInput(toLocalDateTimeInputValue(modal.loan.borrowedAt));
      setShowDateOverride(true);
    } else if (modal.type === 'edit_repayment') {
      setSelectedLoanId(modal.repayment.loanId);
      setAmount(minorToInputValue(modal.repayment.amountMinor));
      setRemark(modal.repayment.remark);
      const prevUnused = modal.repayment.unusedBorrowedMinor ?? 0;
      if (prevUnused <= 0) {
        setRepayFundingMode('other');
        setRepayUnusedAmount('');
      } else if (prevUnused >= modal.repayment.amountMinor) {
        setRepayFundingMode('unused_borrowed');
        setRepayUnusedAmount(minorToInputValue(prevUnused));
      } else {
        setRepayFundingMode('split');
        setRepayUnusedAmount(minorToInputValue(prevUnused));
      }
      setDateInput(toLocalDateTimeInputValue(modal.repayment.repaidAt));
      setShowDateOverride(true);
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

      const accAllocs = accountFundingAllocations.filter(
        (a) => !a.deletedAt && a.accountId === modal.account.id,
      );
      const allocRecord: Record<string, string> = {};
      for (const al of accAllocs) {
        allocRecord[al.loanId] = minorToInputValue(al.amountMinor);
      }
      setSelectedAllocations(allocRecord);
      setFundingSource(
        isResoldAccount(modal.account)
          ? 'personal'
          : (modal.account.fundingSource ??
              (accAllocs.length > 0 ? 'mixed' : 'personal')),
      );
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
    // Only reset modal fields when opening/switching modal target
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal, setHasUnsavedChanges]);

  const outstandingLoanSummaries = useMemo(
    () => loanSummaries.filter((s) => s.outstandingMinor > 0),
    [loanSummaries],
  );

  const activeRepaymentSummary = useMemo(() => {
    if (!modal) return null;
    if (modal.type === 'repay_loan') {
      return (
        outstandingLoanSummaries.find((s) => s.loan.id === selectedLoanId) ??
        outstandingLoanSummaries[0] ??
        null
      );
    }
    if (modal.type === 'edit_repayment') {
      return loanSummaries.find((s) => s.loan.id === modal.repayment.loanId) ?? null;
    }
    return null;
  }, [modal, loanSummaries, outstandingLoanSummaries, selectedLoanId]);

  const editingLoanSummary = useMemo(() => {
    if (modal?.type !== 'edit_loan') return null;
    return loanSummaries.find((s) => s.loan.id === modal.loan.id) ?? null;
  }, [modal, loanSummaries]);

  const selectableLoanOptions: SelectableLoanOption[] = useMemo(() => {
    const editingAccountId =
      modal?.type === 'edit_account' ? modal.account.id : undefined;

    return loanSummaries
      .map((summary) => {
        const currentForThisAcc = editingAccountId
          ? (summary.allocations.find((a) => a.accountId === editingAccountId)
              ?.amountMinor ?? 0)
          : 0;
        return {
          summary,
          maxAvailableMinor: summary.availableMinor + currentForThisAcc,
        };
      })
      .filter((opt) => opt.maxAvailableMinor > 0);
  }, [loanSummaries, modal]);

  if (
    !modal ||
    modal.type === 'settings' ||
    modal.type === 'trade_account' ||
    modal.type === 'trade_history' ||
    modal.type === 'opening_balance'
  ) {
    return null;
  }

  const editingResold =
    modal.type === 'edit_account' && isResoldAccount(modal.account);
  const editingTradeIn =
    modal.type === 'edit_account' && isTradeInAccount(modal.account);
  const editingTraded =
    modal.type === 'edit_account' && isTradedAccount(modal.account);
  const isResellFlow = modal.type === 'resell_account' || editingResold;
  const isPurchaseFundingFlow =
    modal.type === 'buy_account' ||
    (modal.type === 'edit_account' &&
      !editingResold &&
      !editingTradeIn &&
      !editingTraded);
  const isLoanCreateOrEdit = modal.type === 'take_loan' || modal.type === 'edit_loan';
  const isRepayFlow = modal.type === 'repay_loan' || modal.type === 'edit_repayment';

  const markDirty = () => setHasUnsavedChanges(true);

  const handleClose = () => {
    setHasUnsavedChanges(false);
    setModal(null);
  };

  const buildValidatedAllocations = (): FundingAllocationInput[] => {
    if (fundingSource === 'personal') return [];
    const entries = Object.entries(selectedAllocations);
    if (entries.length === 0) {
      throw new Error('Select at least one loan for borrowed or mixed funding.');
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
        const fundingAllocations = buildValidatedAllocations();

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
          fundingSource,
          fundingAllocations,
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
      } else if (modal.type === 'take_loan') {
        if (!lenderName.trim()) throw new Error('Lender name is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);

        let borrowedAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) throw new Error('Enter a valid borrowed date and time.');
          borrowedAt = iso;
        }
        await createLoan({
          lenderName,
          principalAmountMinor: parsed.valueMinor,
          remark,
          borrowedAt,
          dueDate: dueDateInput || null,
        });
      } else if (modal.type === 'edit_loan') {
        if (!lenderName.trim()) throw new Error('Lender name is required.');
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);
        const borrowedIso = fromLocalDateTimeInputValue(dateInput);
        if (!borrowedIso) throw new Error('Enter a valid borrowed date and time.');
        await updateLoan({
          id: modal.loan.id,
          lenderName,
          principalAmountMinor: parsed.valueMinor,
          remark,
          borrowedAt: borrowedIso,
          dueDate: dueDateInput || null,
        });
      } else if (modal.type === 'repay_loan') {
        if (!activeRepaymentSummary) {
          throw new Error('Select an outstanding loan to repay.');
        }
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);

        let unusedBorrowedMinor = 0;
        if (repayFundingMode === 'unused_borrowed') {
          unusedBorrowedMinor = parsed.valueMinor;
        } else if (repayFundingMode === 'split') {
          const parsedUnused = parseCurrencyInput(repayUnusedAmount);
          if (!parsedUnused.ok) {
            throw new Error(`Unused loan portion: ${parsedUnused.error}`);
          }
          if (parsedUnused.valueMinor >= parsed.valueMinor) {
            throw new Error(
              'Split repayment requires unused portion to be less than total repayment. Choose Unused Loan if 100% from unused loan cash.',
            );
          }
          unusedBorrowedMinor = parsedUnused.valueMinor;
        }

        let repaidAt: string | undefined;
        if (showDateOverride) {
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) throw new Error('Enter a valid repayment date and time.');
          repaidAt = iso;
        }
        await createLoanRepayment({
          loanId: activeRepaymentSummary.loan.id,
          amountMinor: parsed.valueMinor,
          unusedBorrowedMinor,
          remark,
          repaidAt,
        });
      } else if (modal.type === 'edit_repayment') {
        const parsed = parseCurrencyInput(amount);
        if (!parsed.ok) throw new Error(parsed.error);

        let unusedBorrowedMinor = 0;
        if (repayFundingMode === 'unused_borrowed') {
          unusedBorrowedMinor = parsed.valueMinor;
        } else if (repayFundingMode === 'split') {
          const parsedUnused = parseCurrencyInput(repayUnusedAmount);
          if (!parsedUnused.ok) {
            throw new Error(`Unused loan portion: ${parsedUnused.error}`);
          }
          if (parsedUnused.valueMinor >= parsed.valueMinor) {
            throw new Error(
              'Split repayment requires unused portion to be less than total repayment.',
            );
          }
          unusedBorrowedMinor = parsedUnused.valueMinor;
        }

        const repaidIso = fromLocalDateTimeInputValue(dateInput);
        if (!repaidIso) throw new Error('Enter a valid repayment date and time.');
        await updateLoanRepayment({
          id: modal.repayment.id,
          amountMinor: parsed.valueMinor,
          unusedBorrowedMinor,
          remark,
          repaidAt: repaidIso,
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
        const lockAcquisition = editingTradeIn || editingTraded;

        let purchaseAmountMinor = modal.account.purchaseAmountMinor;
        let purchasedIso = modal.account.purchasedAt;
        if (!lockAcquisition) {
          const parsedPurchase = parseCurrencyInput(amount);
          if (!parsedPurchase.ok) throw new Error(parsedPurchase.error);
          purchaseAmountMinor = parsedPurchase.valueMinor;
          const iso = fromLocalDateTimeInputValue(dateInput);
          if (!iso) {
            throw new Error(
              editingResold
                ? 'Enter a valid date and time.'
                : 'Enter a valid purchase date and time.',
            );
          }
          purchasedIso = iso;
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

        const fundingAllocations =
          editingResold || lockAcquisition ? undefined : buildValidatedAllocations();

        await updateAccount({
          id: modal.account.id,
          remark,
          purchaseAmountMinor,
          purchasedAt: purchasedIso,
          sellingAmountMinor: sellingMinor,
          soldAt: soldIso,
          fundingSource: editingResold || lockAcquisition ? undefined : fundingSource,
          fundingAllocations,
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

  const titleMap: Record<
    Exclude<
      typeof modal.type,
      'settings' | 'trade_account' | 'trade_history' | 'opening_balance'
    >,
    string
  > = {
    buy_account: 'Buy CODM Account',
    resell_account: 'Resell CODM Account',
    take_loan: 'Take Interest-Free Loan',
    repay_loan: 'Repay Loan',
    edit_loan: 'Edit Loan',
    edit_repayment: 'Edit Loan Repayment',
    sell_account: 'Mark Account as Sold',
    edit_account: editingResold ? 'Edit Resold Account' : 'Edit CODM Account',
    add_expense: 'Add Expense',
    edit_expense: 'Edit Expense',
    add_income: 'Add Other Income',
    edit_income: 'Edit Other Income',
  };

  const parsedAmount = parseCurrencyInput(amount);
  const parsedSell =
    modal.type === 'sell_account' ||
    isResellFlow ||
    (modal.type === 'edit_account' && modal.account.status === 'sold')
      ? parseCurrencyInput(sellingAmount)
      : null;

  let liveProfitMinor: number | null = null;
  if (modal.type === 'sell_account' && parsedSell?.ok) {
    liveProfitMinor = parsedSell.valueMinor - modal.account.purchaseAmountMinor;
  } else if (isResellFlow && parsedAmount.ok && parsedSell?.ok) {
    liveProfitMinor = parsedSell.valueMinor - parsedAmount.valueMinor;
  }

  const maxRepayableMinor =
    modal.type === 'repay_loan' && activeRepaymentSummary
      ? activeRepaymentSummary.outstandingMinor
      : modal.type === 'edit_repayment' && activeRepaymentSummary
        ? activeRepaymentSummary.outstandingMinor + modal.repayment.amountMinor
        : 0;

  const previouslyRepaidForDisplay =
    modal.type === 'edit_repayment' && activeRepaymentSummary
      ? Math.max(0, activeRepaymentSummary.repaidMinor - modal.repayment.amountMinor)
      : (activeRepaymentSummary?.repaidMinor ?? 0);

  const maxUnusedAvailableForRepayMinor =
    modal.type === 'repay_loan' && activeRepaymentSummary
      ? activeRepaymentSummary.availableMinor
      : modal.type === 'edit_repayment' && activeRepaymentSummary
        ? activeRepaymentSummary.availableMinor +
          (modal.repayment.unusedBorrowedMinor ?? 0)
        : 0;

  const parsedRepayUnused = parseCurrencyInput(repayUnusedAmount);

  const emptyRepayState =
    modal.type === 'repay_loan' && outstandingLoanSummaries.length === 0;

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
        emptyRepayState ? (
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              className="min-h-[48px] flex-1 rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => setModal({ type: 'take_loan' })}
              className="min-h-[48px] flex-1 rounded-2xl bg-sky-600 px-4 text-sm font-semibold text-white transition hover:bg-sky-500"
            >
              Take Loan Instead
            </button>
          </div>
        ) : (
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
        )
      }
    >
      {emptyRepayState ? (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 text-center dark:border-slate-800 dark:bg-slate-900/60">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            No outstanding loans
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            All recorded loans have been repaid or none exist yet.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* TAKE / EDIT LOAN FIELDS */}
          {isLoanCreateOrEdit && (
            <>
              <div className="flex items-center justify-between rounded-xl bg-sky-500/10 px-3 py-2 text-xs font-medium text-sky-700 dark:text-sky-300">
                <span>Interest Rate</span>
                <span className="font-semibold">0% Interest-Free</span>
              </div>

              <div>
                <label
                  htmlFor="field-lender"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Lender Name
                </label>
                <input
                  id="field-lender"
                  type="text"
                  autoFocus
                  required
                  placeholder="e.g. Kamal, Kasun, Friend"
                  value={lenderName}
                  onChange={(e) => {
                    setLenderName(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="field-amount"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Loan Amount (LKR)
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
                {modal.type === 'take_loan' && parsedAmount.ok && (
                  <p className="tabular-nums mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    Initial outstanding balance:{' '}
                    <strong className="text-amber-600 dark:text-amber-400">
                      {formatCurrency(parsedAmount.valueMinor)}
                    </strong>
                  </p>
                )}
                {modal.type === 'edit_loan' &&
                  editingLoanSummary &&
                  (editingLoanSummary.repaidMinor > 0 ||
                    editingLoanSummary.allocatedMinor > 0) && (
                    <p className="tabular-nums mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Minimum principal allowed:{' '}
                      {formatCurrency(
                        Math.max(
                          editingLoanSummary.repaidMinor,
                          editingLoanSummary.allocatedMinor,
                        ),
                      )}
                    </p>
                  )}
              </div>

              {/* Repayment Source Selector (defaults to Other Funds) */}
              <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Repayment Source
                  </span>
                  <span className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                    Unused loan funds: {formatCurrency(maxUnusedAvailableForRepayMinor)}
                  </span>
                </div>

                {maxUnusedAvailableForRepayMinor > 0 ? (
                  <>
                    <div
                      role="radiogroup"
                      aria-label="Repayment Source"
                      className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900"
                    >
                      {(
                        [
                          { id: 'other', label: 'Other Funds' },
                          { id: 'unused_borrowed', label: 'Unused Loan' },
                          { id: 'split', label: 'Split' },
                        ] as const
                      ).map((opt) => {
                        const active = repayFundingMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => {
                              setRepayFundingMode(opt.id);
                              markDirty();
                            }}
                            className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition ${
                              active
                                ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600'
                                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {repayFundingMode === 'other' && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Paid using personal money or CODM sales proceeds.
                      </p>
                    )}

                    {repayFundingMode === 'unused_borrowed' && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Returning idle unallocated loan cash directly (reduces remaining
                        unused borrowing funds).
                      </p>
                    )}

                    {repayFundingMode === 'unused_borrowed' &&
                      parsedAmount.ok &&
                      parsedAmount.valueMinor > maxUnusedAvailableForRepayMinor && (
                        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          Exceeds remaining unused loan funds (
                          {formatCurrency(maxUnusedAvailableForRepayMinor)}). Use Split
                          if combining with personal/sales funds.
                        </p>
                      )}

                    {repayFundingMode === 'split' && (
                      <div className="space-y-2 pt-1">
                        <div>
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <label
                              htmlFor="field-repay-unused"
                              className="text-xs font-medium text-slate-600 dark:text-slate-300"
                            >
                              From Unused Loan Funds (LKR)
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                const cap = parsedAmount.ok
                                  ? Math.min(
                                      maxUnusedAvailableForRepayMinor,
                                      Math.max(0, parsedAmount.valueMinor - 100),
                                    )
                                  : maxUnusedAvailableForRepayMinor;
                                if (cap > 0) {
                                  setRepayUnusedAmount(minorToInputValue(cap));
                                  markDirty();
                                }
                              }}
                              className="rounded-lg bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              Max Unused
                            </button>
                          </div>
                          <input
                            id="field-repay-unused"
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            value={repayUnusedAmount}
                            onChange={(e) => {
                              setRepayUnusedAmount(e.target.value);
                              markDirty();
                            }}
                            className="tabular-nums min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                        </div>

                        {parsedAmount.ok && parsedRepayUnused.ok && (
                          <div className="flex items-center justify-between rounded-xl bg-white px-3 py-2 text-xs dark:bg-slate-900">
                            <span className="text-slate-500 dark:text-slate-400">
                              From Other Funds (Personal / Sales)
                            </span>
                            <span
                              className={`tabular-nums font-semibold ${
                                parsedAmount.valueMinor - parsedRepayUnused.valueMinor <= 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {formatCurrency(
                                parsedAmount.valueMinor - parsedRepayUnused.valueMinor,
                              )}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Other Funds selected — all borrowed principal has already been
                    allocated to purchases or returned.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="field-remark"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Remark (Optional)
                </label>
                <input
                  id="field-remark"
                  type="text"
                  placeholder="e.g. For CODM stock purchase"
                  value={remark}
                  onChange={(e) => {
                    setRemark(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="field-due-date"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Repayment Due Date (Optional)
                </label>
                <input
                  id="field-due-date"
                  type="date"
                  value={dueDateInput}
                  onChange={(e) => {
                    setDueDateInput(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </>
          )}

          {/* REPAY / EDIT REPAYMENT FIELDS */}
          {isRepayFlow && activeRepaymentSummary && (
            <>
              <div>
                <label
                  htmlFor="field-loan-select"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Loan
                </label>
                <select
                  id="field-loan-select"
                  disabled={modal.type === 'edit_repayment'}
                  value={activeRepaymentSummary.loan.id}
                  onChange={(e) => {
                    setSelectedLoanId(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-3.5 text-base font-medium text-slate-900 focus:border-emerald-500 focus:outline-none disabled:opacity-75 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {(modal.type === 'repay_loan'
                    ? outstandingLoanSummaries
                    : [activeRepaymentSummary]
                  ).map((s) => (
                    <option key={s.loan.id} value={s.loan.id}>
                      {s.loan.lenderName} — Bal{' '}
                      {formatCurrency(
                        modal.type === 'edit_repayment'
                          ? maxRepayableMinor
                          : s.outstandingMinor,
                      )}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/70">
                <div className="min-w-0">
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Original
                  </span>
                  <span className="tabular-nums break-words font-semibold text-slate-900 dark:text-slate-100">
                    {formatCurrency(activeRepaymentSummary.loan.principalAmountMinor)}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Prev. Repaid
                  </span>
                  <span className="tabular-nums break-words font-semibold text-emerald-600 dark:text-emerald-400">
                    {formatCurrency(previouslyRepaidForDisplay)}
                  </span>
                </div>
                <div className="min-w-0 text-right">
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Outstanding
                  </span>
                  <span className="tabular-nums break-words font-bold text-amber-600 dark:text-amber-400">
                    {formatCurrency(maxRepayableMinor)}
                  </span>
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="field-amount"
                    className="text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    Repayment Amount (LKR)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAmount(minorToInputValue(maxRepayableMinor));
                      markDirty();
                    }}
                    className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-500/25 dark:text-emerald-300"
                  >
                    Pay Full Balance
                  </button>
                </div>
                <input
                  id="field-amount"
                  type="text"
                  inputMode="decimal"
                  autoFocus
                  required
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    markDirty();
                  }}
                  className="tabular-nums min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base font-semibold text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                {parsedAmount.ok && parsedAmount.valueMinor > maxRepayableMinor && (
                  <p className="mt-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                    Cannot exceed outstanding balance of{' '}
                    {formatCurrency(maxRepayableMinor)}.
                  </p>
                )}
              </div>

              {/* Repayment Source Selector (defaults to Other Funds) */}
              <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Repayment Source
                  </span>
                  <span className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                    Unused loan funds: {formatCurrency(maxUnusedAvailableForRepayMinor)}
                  </span>
                </div>

                {maxUnusedAvailableForRepayMinor > 0 ? (
                  <>
                    <div
                      role="radiogroup"
                      aria-label="Repayment Source"
                      className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900"
                    >
                      {(
                        [
                          { id: 'other', label: 'Other Funds' },
                          { id: 'unused_borrowed', label: 'Unused Loan' },
                          { id: 'split', label: 'Split' },
                        ] as const
                      ).map((opt) => {
                        const active = repayFundingMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => {
                              setRepayFundingMode(opt.id);
                              markDirty();
                            }}
                            className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition ${
                              active
                                ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600'
                                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {repayFundingMode === 'other' && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Paid using personal money or CODM sales proceeds.
                      </p>
                    )}

                    {repayFundingMode === 'unused_borrowed' && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Returning idle unallocated loan cash directly (reduces remaining
                        unused borrowing funds).
                      </p>
                    )}

                    {repayFundingMode === 'unused_borrowed' &&
                      parsedAmount.ok &&
                      parsedAmount.valueMinor > maxUnusedAvailableForRepayMinor && (
                        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          Exceeds remaining unused loan funds (
                          {formatCurrency(maxUnusedAvailableForRepayMinor)}). Use Split
                          if combining with personal/sales funds.
                        </p>
                      )}

                    {repayFundingMode === 'split' && (
                      <div className="space-y-2 pt-1">
                        <div>
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <label
                              htmlFor="field-repay-unused"
                              className="text-xs font-medium text-slate-600 dark:text-slate-300"
                            >
                              From Unused Loan Funds (LKR)
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                const cap = parsedAmount.ok
                                  ? Math.min(
                                      maxUnusedAvailableForRepayMinor,
                                      Math.max(0, parsedAmount.valueMinor - 100),
                                    )
                                  : maxUnusedAvailableForRepayMinor;
                                if (cap > 0) {
                                  setRepayUnusedAmount(minorToInputValue(cap));
                                  markDirty();
                                }
                              }}
                              className="rounded-lg bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              Max Unused
                            </button>
                          </div>
                          <input
                            id="field-repay-unused"
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            value={repayUnusedAmount}
                            onChange={(e) => {
                              setRepayUnusedAmount(e.target.value);
                              markDirty();
                            }}
                            className="tabular-nums min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base font-semibold text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                          />
                        </div>

                        {parsedAmount.ok && parsedRepayUnused.ok && (
                          <div className="flex items-center justify-between rounded-xl bg-white px-3 py-2 text-xs dark:bg-slate-900">
                            <span className="text-slate-500 dark:text-slate-400">
                              From Other Funds (Personal / Sales)
                            </span>
                            <span
                              className={`tabular-nums font-semibold ${
                                parsedAmount.valueMinor - parsedRepayUnused.valueMinor <= 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {formatCurrency(
                                parsedAmount.valueMinor - parsedRepayUnused.valueMinor,
                              )}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Other Funds selected — all borrowed principal has already been
                    allocated to purchases or returned.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="field-remark"
                  className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Remark (Optional)
                </label>
                <input
                  id="field-remark"
                  type="text"
                  placeholder="e.g. Partial transfer, Bank settled"
                  value={remark}
                  onChange={(e) => {
                    setRemark(e.target.value);
                    markDirty();
                  }}
                  className="min-h-[48px] w-full rounded-2xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </>
          )}

          {/* ACCOUNT / EXPENSE / INCOME REMARK */}
          {!isLoanCreateOrEdit && !isRepayFlow && (
            <>
              {modal.type === 'sell_account' ? (
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/70">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Account
                  </p>
                  <p className="mt-0.5 break-words text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {modal.account.remark}
                  </p>
                  <p className="tabular-nums mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {isTradeInAccount(modal.account) ? 'Carrying Cost' : 'Purchase Cost'}:{' '}
                    {formatCurrency(modal.account.purchaseAmountMinor)}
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
                      CODM account sales and borrowed loans are tracked separately and
                      are not recorded here.
                    </p>
                  )}
                </div>
              )}

              {modal.type !== 'sell_account' && !editingTradeIn && !editingTraded && (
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

              {(editingTradeIn || editingTraded) && (
                <div className="rounded-2xl border border-cyan-500/25 bg-cyan-500/5 p-3 text-xs text-cyan-800 dark:text-cyan-200">
                  <p className="font-semibold">
                    {editingTradeIn ? 'Trade-In Account Cost' : 'Traded Account Cost'}:{' '}
                    {formatCurrency(modal.account.purchaseAmountMinor)}
                  </p>
                  <p className="mt-0.5 text-[11px] opacity-80">
                    Carrying cost, trade date, and loan exposure are controlled by the trade chain
                    and cannot be edited here.
                  </p>
                </div>
              )}

              {isPurchaseFundingFlow && (
                <FundingAllocationFields
                  fundingSource={fundingSource}
                  onChangeFundingSource={(next) => {
                    setFundingSource(next);
                    if (next === 'personal') {
                      setSelectedAllocations({});
                    }
                    markDirty();
                  }}
                  purchaseAmountMinor={parsedAmount.ok ? parsedAmount.valueMinor : null}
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
            </>
          )}

          {/* DATE / TIME ADJUSTMENT TOGGLE */}
          {!showDateOverride &&
            (modal.type === 'buy_account' ||
              modal.type === 'resell_account' ||
              modal.type === 'sell_account' ||
              modal.type === 'take_loan' ||
              modal.type === 'repay_loan' ||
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

          {showDateOverride &&
            (modal.type !== 'edit_account' ||
              (!editingTradeIn && !editingTraded) ||
              modal.account.status === 'sold') && (
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
              {modal.type !== 'sell_account' && !editingTradeIn && !editingTraded && (
                <div>
                  <label
                    htmlFor="field-date"
                    className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    {isResellFlow
                      ? 'Transaction Date & Time'
                      : modal.type === 'buy_account' || modal.type === 'edit_account'
                        ? 'Purchase Date & Time'
                        : isLoanCreateOrEdit
                          ? 'Borrowed Date & Time'
                          : isRepayFlow
                            ? 'Repayment Date & Time'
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

          {(modal.type === 'edit_income' || modal.type === 'edit_expense') && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 text-xs">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">
                    Starting Balance Carry-Over?
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {activeOpeningBalance
                      ? 'An active opening balance already exists.'
                      : 'Convert this entry to an opening balance so it is excluded from earned income or expenses.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={Boolean(activeOpeningBalance)}
                  onClick={() => {
                    setHasUnsavedChanges(false);
                    if (modal.type === 'edit_income') {
                      setModal({
                        type: 'opening_balance',
                        initialConversionSource: {
                          sourceType: 'income',
                          record: modal.income,
                        },
                      });
                    } else if (modal.type === 'edit_expense') {
                      setModal({
                        type: 'opening_balance',
                        initialConversionSource: {
                          sourceType: 'expense',
                          record: modal.expense,
                        },
                      });
                    }
                  }}
                  className="min-h-[38px] shrink-0 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                >
                  Convert to Opening Balance
                </button>
              </div>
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
      )}
    </KeyboardAwareModal>
  );
}
