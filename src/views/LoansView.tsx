import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Coins,
  Edit3,
  History,
  Landmark,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useFinance } from '../context/FinanceContext';
import { deleteLoan, deleteLoanRepayment } from '../db/database';
import { formatCurrency } from '../lib/currency';
import { formatLocalDateTime } from '../lib/dates';
import type { LoanRepayment, LoanSummary } from '../types/finance';

type LoansFilter = 'all' | 'active' | 'paid' | 'overdue';

function formatLoanDueDate(dueDate: string): string {
  const [y, m, d] = dueDate.split('-').map(Number);
  if (!y || !m || !d) return dueDate;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(y, m - 1, d));
}

export function LoansView() {
  const { loanSummaries, setModal } = useFinance();
  const [filter, setFilter] = useState<LoansFilter>('all');
  const [search, setSearch] = useState('');
  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});
  const [confirmDeleteLoan, setConfirmDeleteLoan] = useState<LoanSummary | null>(null);
  const [blockedDeleteLoan, setBlockedDeleteLoan] = useState<LoanSummary | null>(null);
  const [confirmDeleteRepayment, setConfirmDeleteRepayment] =
    useState<LoanRepayment | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const metrics = useMemo(() => {
    let totalBorrowedMinor = 0;
    let totalRepaidMinor = 0;
    let totalOutstandingMinor = 0;
    let activeCount = 0;
    let paidCount = 0;
    let overdueCount = 0;

    for (const item of loanSummaries) {
      totalBorrowedMinor += item.loan.principalAmountMinor;
      totalRepaidMinor += item.repaidMinor;
      totalOutstandingMinor += item.outstandingMinor;
      if (item.status === 'paid') {
        paidCount += 1;
      } else {
        activeCount += 1;
      }
      if (item.isOverdue) {
        overdueCount += 1;
      }
    }

    return {
      allCount: loanSummaries.length,
      totalBorrowedMinor,
      totalRepaidMinor,
      totalOutstandingMinor,
      activeCount,
      paidCount,
      overdueCount,
    };
  }, [loanSummaries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return loanSummaries.filter((item) => {
      if (filter === 'active' && item.status === 'paid') return false;
      if (filter === 'paid' && item.status !== 'paid') return false;
      if (filter === 'overdue' && !item.isOverdue) return false;
      if (q) {
        const hay = `${item.loan.lenderName} ${item.loan.remark}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [loanSummaries, filter, search]);

  const filterTabs: Array<{ id: LoansFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: metrics.allCount },
    { id: 'active', label: 'Active', count: metrics.activeCount },
    { id: 'paid', label: 'Paid', count: metrics.paidCount },
    { id: 'overdue', label: 'Overdue', count: metrics.overdueCount },
  ];

  const handleDeleteLoanRequest = (item: LoanSummary) => {
    setActionError(null);
    if (item.repayments.length > 0 || item.allocations.length > 0) {
      setBlockedDeleteLoan(item);
    } else {
      setConfirmDeleteLoan(item);
    }
  };

  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">
            Loans & Liabilities
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Zero-interest principal tracking & CODM funding
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setModal({ type: 'repay_loan' })}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 shadow-xs transition hover:bg-slate-50 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <Coins className="h-3.5 w-3.5 text-amber-500" />
            <span>Repay Loan</span>
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: 'take_loan' })}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-sky-600 px-3.5 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 active:scale-95"
          >
            <Plus className="h-4 w-4" />
            <span>Take Loan</span>
          </button>
        </div>
      </div>

      {/* Overview Summary Card */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Outstanding Debt
            </p>
            <p
              className={`tabular-nums mt-1 break-words text-2xl font-bold tracking-tight ${
                metrics.totalOutstandingMinor > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {formatCurrency(metrics.totalOutstandingMinor)}
            </p>
          </div>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-500">
            <Landmark className="h-5 w-5" />
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Total Borrowed
            </span>
            <span className="tabular-nums mt-0.5 block break-words font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(metrics.totalBorrowedMinor)}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Total Repaid
            </span>
            <span className="tabular-nums mt-0.5 block break-words font-semibold text-emerald-600 dark:text-emerald-400">
              {formatCurrency(metrics.totalRepaidMinor)}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Active Loans
            </span>
            <span className="tabular-nums mt-0.5 block font-semibold text-slate-900 dark:text-slate-100">
              {metrics.activeCount}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Fully Paid Loans
            </span>
            <span className="tabular-nums mt-0.5 block font-semibold text-emerald-600 dark:text-emerald-400">
              {metrics.paidCount}
            </span>
          </div>
        </div>
      </section>

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl bg-rose-500/10 px-4 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-400"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Filter Pills */}
      <div className="grid grid-cols-4 gap-1 rounded-2xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-[#111827]">
        {filterTabs.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`min-h-[40px] min-w-0 truncate rounded-xl px-1 text-[11px] font-semibold transition sm:px-2 sm:text-xs ${
                active
                  ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600 dark:text-white'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          );
        })}
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          aria-label="Search loans by lender or remark"
          placeholder="Search by lender or remark..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-h-[46px] w-full rounded-2xl border border-slate-200 bg-white pr-10 pl-10 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-[#111827] dark:text-slate-100"
        />
        {search && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearch('')}
            className="absolute top-1/2 right-2.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Loan Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white px-5 py-10 text-center dark:border-slate-800 dark:bg-[#111827]">
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            No matching loans
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {search
              ? 'Try another lender name or switch filters.'
              : 'Tap "Take Loan" to record an interest-free loan.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item) => {
            const { loan } = item;
            const progressPct = Math.min(
              100,
              Math.round((item.repaidMinor / loan.principalAmountMinor) * 100),
            );
            const showReps = Boolean(expandedHistory[loan.id]);
            const statusLabel =
              item.status === 'paid'
                ? 'Paid'
                : item.status === 'partially_paid'
                  ? 'Partially Paid'
                  : 'Active';
            const statusClasses =
              item.status === 'paid'
                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : item.status === 'partially_paid'
                  ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400';

            return (
              <article
                key={loan.id}
                className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-[#111827]"
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="truncate text-base font-semibold text-slate-900 dark:text-slate-50">
                        {loan.lenderName}
                      </h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusClasses}`}
                      >
                        {statusLabel}
                      </span>
                      {item.isOverdue && (
                        <span className="rounded-full bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                          Overdue
                        </span>
                      )}
                    </div>
                    {loan.remark && (
                      <p className="mt-0.5 break-words text-xs text-slate-600 dark:text-slate-300">
                        {loan.remark}
                      </p>
                    )}
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      Borrowed {formatLocalDateTime(loan.borrowedAt)}
                      {loan.dueDate ? ` · Due ${formatLoanDueDate(loan.dueDate)}` : ''}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Edit loan from ${loan.lenderName}`}
                      onClick={() => setModal({ type: 'edit_loan', loan })}
                      className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete loan from ${loan.lenderName}`}
                      onClick={() => handleDeleteLoanRequest(item)}
                      className="flex h-10 w-10 items-center justify-center rounded-xl text-rose-500 transition hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Amounts Grid */}
                <div className="mt-3 grid grid-cols-3 gap-2 rounded-2xl bg-slate-50 p-3 text-xs dark:bg-slate-900/70">
                  <div className="min-w-0">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Original
                    </span>
                    <span className="tabular-nums break-words font-semibold text-slate-900 dark:text-slate-100">
                      {formatCurrency(loan.principalAmountMinor)}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Repaid
                    </span>
                    <span className="tabular-nums break-words font-semibold text-emerald-600 dark:text-emerald-400">
                      {formatCurrency(item.repaidMinor)}
                    </span>
                  </div>
                  <div className="min-w-0 text-right">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Outstanding
                    </span>
                    <span
                      className={`tabular-nums break-words font-bold ${
                        item.outstandingMinor > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {formatCurrency(item.outstandingMinor)}
                    </span>
                  </div>
                </div>

                {/* Repayment Progress Bar */}
                <div className="mt-2.5">
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span>Repayment Progress</span>
                    <span className="tabular-nums font-medium">{progressPct}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all ${
                        item.status === 'paid' ? 'bg-emerald-500' : 'bg-sky-500'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                {/* Purchase Funding Capacity & Investments */}
                <div className="mt-3 rounded-2xl border border-slate-100 bg-slate-50/60 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/40">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-slate-600 dark:text-slate-300">
                      Funding Allocation
                    </span>
                    <span className="tabular-nums text-slate-500 dark:text-slate-400">
                      Allocated {formatCurrency(item.allocatedMinor)}
                      {item.repaidFromUnusedMinor > 0
                        ? ` · Returned Unused ${formatCurrency(item.repaidFromUnusedMinor)}`
                        : ''}{' '}
                      · Available{' '}
                      <strong className="text-slate-800 dark:text-slate-200">
                        {formatCurrency(item.availableMinor)}
                      </strong>
                    </span>
                  </div>

                  {item.allocations.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                      {item.allocations.map((alloc) => (
                        <li
                          key={alloc.id}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">
                            {alloc.account?.remark ?? 'CODM Account'}{' '}
                            <span className="text-slate-400">
                              ({alloc.account?.status === 'sold' ? 'Sold' : 'Unsold'})
                            </span>
                          </span>
                          <span className="tabular-nums shrink-0 font-semibold text-slate-800 dark:text-slate-200">
                            {formatCurrency(alloc.amountMinor)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Card Actions */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedHistory((prev) => ({
                        ...prev,
                        [loan.id]: !prev[loan.id],
                      }))
                    }
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <History className="h-3.5 w-3.5" />
                    <span>Repayments ({item.repayments.length})</span>
                    {showReps ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>

                  {item.outstandingMinor > 0 && (
                    <button
                      type="button"
                      onClick={() => setModal({ type: 'repay_loan', loanId: loan.id })}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white transition hover:bg-emerald-500 active:scale-95"
                    >
                      <Coins className="h-3.5 w-3.5" />
                      <span>Repay</span>
                    </button>
                  )}
                </div>

                {/* Repayment History Drawer */}
                {showReps && (
                  <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                    {item.repayments.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No repayments recorded yet.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {item.repayments.map((rep) => {
                          const unused = rep.unusedBorrowedMinor ?? 0;
                          const other = rep.otherFundsMinor ?? rep.amountMinor - unused;
                          const sourceBadge =
                            unused <= 0
                              ? 'Other Funds'
                              : other <= 0
                                ? 'Unused Loan'
                                : `Split (${formatCurrency(unused)} unused · ${formatCurrency(other)} other)`;

                          return (
                            <li
                              key={rep.id}
                              className="flex items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-900/60"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                                    {formatCurrency(rep.amountMinor)}
                                  </p>
                                  <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                    {sourceBadge}
                                  </span>
                                </div>
                                <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                                  {formatLocalDateTime(rep.repaidAt)}
                                  {rep.remark ? ` · ${rep.remark}` : ''}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  aria-label="Edit repayment"
                                  onClick={() =>
                                    setModal({ type: 'edit_repayment', repayment: rep })
                                  }
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Delete repayment"
                                  onClick={() => setConfirmDeleteRepayment(rep)}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg text-rose-500 hover:bg-rose-500/10"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Blocked Loan Deletion Notice */}
      <ConfirmDialog
        open={blockedDeleteLoan !== null}
        title="Loan has active references"
        description={
          blockedDeleteLoan
            ? `Cannot delete loan from "${blockedDeleteLoan.loan.lenderName}" while ${blockedDeleteLoan.repayments.length} repayment(s) and ${blockedDeleteLoan.allocations.length} CODM purchase allocation(s) reference it. Remove those repayments or switch the funded CODM accounts back to Personal Funds first.`
            : ''
        }
        confirmLabel="Understood"
        destructive={false}
        onConfirm={() => setBlockedDeleteLoan(null)}
        onCancel={() => setBlockedDeleteLoan(null)}
      />

      {/* Safe Loan Delete Confirm */}
      <ConfirmDialog
        open={confirmDeleteLoan !== null}
        title="Delete loan record?"
        description={
          confirmDeleteLoan
            ? `Delete the interest-free loan of ${formatCurrency(confirmDeleteLoan.loan.principalAmountMinor)} from "${confirmDeleteLoan.loan.lenderName}"?`
            : ''
        }
        confirmLabel="Delete"
        destructive={true}
        onConfirm={() => {
          if (confirmDeleteLoan) {
            void deleteLoan(confirmDeleteLoan.loan.id).catch((err) => {
              setActionError(
                err instanceof Error ? err.message : 'Could not delete loan.',
              );
            });
          }
          setConfirmDeleteLoan(null);
        }}
        onCancel={() => setConfirmDeleteLoan(null)}
      />

      {/* Repayment Delete Confirm */}
      <ConfirmDialog
        open={confirmDeleteRepayment !== null}
        title="Delete loan repayment?"
        description={
          confirmDeleteRepayment
            ? `Deleting this repayment of ${formatCurrency(confirmDeleteRepayment.amountMinor)} will restore that amount to the loan's outstanding balance.`
            : ''
        }
        confirmLabel="Delete"
        destructive={true}
        onConfirm={() => {
          if (confirmDeleteRepayment) {
            void deleteLoanRepayment(confirmDeleteRepayment.id);
          }
          setConfirmDeleteRepayment(null);
        }}
        onCancel={() => setConfirmDeleteRepayment(null)}
      />
    </div>
  );
}
