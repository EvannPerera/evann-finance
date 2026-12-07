import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Edit3,
  History,
  Landmark,
  Plus,
  Repeat,
  Search,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useFinance } from '../context/FinanceContext';
import {
  deleteAccount,
  deleteExpense,
  deleteLoan,
  deleteLoanRepayment,
  deleteOpeningBalance,
  deleteOtherIncome,
} from '../db/database';
import { buildUnifiedTransactions } from '../lib/calculations';
import { formatCurrency } from '../lib/currency';
import { formatLocalDateTime, isInLocalMonth } from '../lib/dates';
import type { UnifiedTransaction } from '../types/finance';

type LedgerFilter = 'all' | 'codm' | 'loans' | 'expense' | 'income';

export function TransactionsView() {
  const {
    accounts,
    accountTrades,
    expenses,
    otherIncomes,
    openingBalances,
    loans,
    loanRepayments,
    accountFundingAllocations,
    selectedYear,
    selectedMonth,
    setModal,
  } = useFinance();

  const [filter, setFilter] = useState<LedgerFilter>('all');
  const [scope, setScope] = useState<'month' | 'all_time'>('month');
  const [search, setSearch] = useState('');
  const [pendingDelete, setPendingDelete] = useState<UnifiedTransaction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const allTransactions = useMemo(
    () =>
      buildUnifiedTransactions(accounts, expenses, otherIncomes, {
        loans,
        repayments: loanRepayments,
        allocations: accountFundingAllocations,
        trades: accountTrades,
        openingBalances,
      }),
    [
      accounts,
      expenses,
      otherIncomes,
      openingBalances,
      loans,
      loanRepayments,
      accountFundingAllocations,
      accountTrades,
    ],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTransactions.filter((tx) => {
      if (scope === 'month' && !isInLocalMonth(tx.occurredAt, selectedYear, selectedMonth)) {
        return false;
      }
      if (filter === 'expense' && tx.kind !== 'expense') return false;
      if (filter === 'income' && tx.kind !== 'income') return false;
      if (
        filter === 'codm' &&
        tx.kind !== 'account_purchase' &&
        tx.kind !== 'account_sale' &&
        tx.kind !== 'account_resale' &&
        tx.kind !== 'account_trade'
      ) {
        return false;
      }
      if (
        filter === 'loans' &&
        tx.kind !== 'loan_received' &&
        tx.kind !== 'loan_repayment'
      ) {
        return false;
      }
      if (q && !tx.remark.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allTransactions, filter, scope, search, selectedYear, selectedMonth]);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const expenseById = useMemo(() => new Map(expenses.map((e) => [e.id, e])), [expenses]);
  const incomeById = useMemo(
    () => new Map(otherIncomes.map((i) => [i.id, i])),
    [otherIncomes],
  );
  const loanById = useMemo(() => new Map(loans.map((l) => [l.id, l])), [loans]);
  const repaymentById = useMemo(
    () => new Map(loanRepayments.map((r) => [r.id, r])),
    [loanRepayments],
  );

  const tradeById = useMemo(
    () => new Map(accountTrades.map((t) => [t.id, t])),
    [accountTrades],
  );

  const handleEdit = (tx: UnifiedTransaction) => {
    setActionError(null);
    if (tx.kind === 'opening_balance') {
      setModal({ type: 'opening_balance' });
    } else if (tx.kind === 'account_trade') {
      const trade = tradeById.get(tx.sourceId);
      if (trade) {
        setModal({ type: 'trade_history', chainId: trade.chainId });
      }
    } else if (tx.kind === 'expense') {
      const exp = expenseById.get(tx.sourceId);
      if (exp) setModal({ type: 'edit_expense', expense: exp });
    } else if (tx.kind === 'income') {
      const inc = incomeById.get(tx.sourceId);
      if (inc) setModal({ type: 'edit_income', income: inc });
    } else if (tx.kind === 'loan_received') {
      const loan = loanById.get(tx.sourceId);
      if (loan) setModal({ type: 'edit_loan', loan });
    } else if (tx.kind === 'loan_repayment') {
      const rep = repaymentById.get(tx.sourceId);
      if (rep) setModal({ type: 'edit_repayment', repayment: rep });
    } else {
      const acc = accountById.get(tx.sourceId);
      if (acc) setModal({ type: 'edit_account', account: acc });
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setActionError(null);
    try {
      if (pendingDelete.kind === 'opening_balance') {
        await deleteOpeningBalance(pendingDelete.sourceId);
      } else if (pendingDelete.kind === 'expense') {
        await deleteExpense(pendingDelete.sourceId);
      } else if (pendingDelete.kind === 'income') {
        await deleteOtherIncome(pendingDelete.sourceId);
      } else if (pendingDelete.kind === 'loan_received') {
        await deleteLoan(pendingDelete.sourceId);
      } else if (pendingDelete.kind === 'loan_repayment') {
        await deleteLoanRepayment(pendingDelete.sourceId);
      } else {
        await deleteAccount(pendingDelete.sourceId);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete record.');
    } finally {
      setPendingDelete(null);
    }
  };

  const filterButtons: Array<{ id: LedgerFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'codm', label: 'CODM' },
    { id: 'loans', label: 'Loans' },
    { id: 'expense', label: 'Exp' },
    { id: 'income', label: 'Inc' },
  ];

  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">
          Transactions
        </h2>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setModal({ type: 'add_expense' })}
            className="inline-flex min-h-[40px] items-center gap-1 rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white transition hover:bg-rose-500 active:scale-95"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Expense</span>
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: 'add_income' })}
            className="inline-flex min-h-[40px] items-center gap-1 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white transition hover:bg-emerald-500 active:scale-95"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Income</span>
          </button>
        </div>
      </div>

      {/* Category & Period Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid min-w-0 flex-1 grid-cols-5 gap-1 rounded-2xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-[#111827]">
          {filterButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilter(btn.id)}
              className={`min-h-[38px] min-w-0 truncate rounded-xl px-1.5 text-[11px] font-semibold transition sm:px-2 sm:text-xs ${
                filter === btn.id
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setScope((s) => (s === 'month' ? 'all_time' : 'month'))}
          className="min-h-[46px] shrink-0 rounded-2xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-800 dark:bg-[#111827] dark:text-slate-200"
        >
          {scope === 'month' ? 'Selected Month' : 'All History'}
        </button>
      </div>

      {/* Search */}
      {actionError && (
        <p
          role="alert"
          className="rounded-2xl bg-rose-500/10 px-4 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-400"
        >
          {actionError}
        </p>
      )}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          aria-label="Search transactions by remark"
          placeholder="Search by remark..."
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

      {/* Transaction List */}
      {filtered.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white px-5 py-10 text-center dark:border-slate-800 dark:bg-[#111827]">
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            No transactions found
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {scope === 'month'
              ? 'Switch to All History or add a new expense or income entry.'
              : 'Your recorded expenses, incomes, and CODM trades will appear here.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-100 rounded-3xl border border-slate-200 bg-white px-4 dark:divide-slate-800/80 dark:border-slate-800 dark:bg-[#111827]">
          {filtered.map((tx) => {
            const isInflow = tx.signedCashFlowMinor >= 0;
            const kindLabel =
              tx.kind === 'opening_balance'
                ? tx.convertedFromType
                  ? `Opening Balance (Converted from ${tx.convertedFromType === 'income' ? 'Income' : 'Expense'})`
                  : 'Opening Balance'
                : tx.kind === 'expense'
                  ? 'Expense'
                : tx.kind === 'income'
                  ? 'Other Income'
                  : tx.kind === 'account_purchase'
                    ? 'CODM Purchase'
                    : tx.kind === 'account_resale'
                      ? 'Resold Account'
                      : tx.kind === 'account_trade'
                        ? 'Account Trade'
                        : tx.kind === 'loan_received'
                          ? 'Loan Received (0%)'
                          : tx.kind === 'loan_repayment'
                            ? 'Loan Repayment'
                            : 'CODM Sale';

            return (
              <div
                key={tx.id}
                className="flex items-center justify-between gap-2 py-3.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      tx.kind === 'opening_balance'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : tx.kind === 'account_resale'
                          ? 'bg-indigo-500/15 text-indigo-500'
                          : tx.kind === 'account_trade'
                            ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                            : tx.kind === 'loan_received'
                              ? 'bg-sky-500/15 text-sky-500'
                              : tx.kind === 'loan_repayment'
                                ? 'bg-amber-500/15 text-amber-500'
                                : isInflow
                                  ? 'bg-emerald-500/15 text-emerald-500'
                                  : 'bg-rose-500/15 text-rose-500'
                    }`}
                  >
                    {tx.kind === 'opening_balance' ? (
                      <Wallet className="h-4 w-4" />
                    ) : tx.kind === 'account_resale' ? (
                      <Repeat className="h-4 w-4" />
                    ) : tx.kind === 'account_trade' ? (
                      <ArrowRightLeft className="h-4 w-4" />
                    ) : tx.kind === 'loan_received' || tx.kind === 'loan_repayment' ? (
                      <Landmark className="h-4 w-4" />
                    ) : isInflow ? (
                      <ArrowDownLeft className="h-4 w-4" />
                    ) : (
                      <ArrowUpRight className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {tx.remark}
                    </p>
                    <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {kindLabel} · {formatLocalDateTime(tx.occurredAt)}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                  <div className="text-right">
                    <p
                      className={`tabular-nums text-xs font-bold sm:text-sm ${
                        tx.kind === 'account_trade' && tx.signedCashFlowMinor === 0
                          ? 'text-cyan-600 dark:text-cyan-400'
                          : isInflow
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(tx.signedCashFlowMinor, { showSign: true })}
                    </p>
                    {tx.kind === 'account_trade' ? (
                      <p className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        Cost {formatCurrency(tx.carryingCostAfterMinor ?? 0)}
                      </p>
                    ) : tx.kind === 'account_resale' && tx.supplierCostMinor !== undefined ? (
                      <p className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        Sale {formatCurrency(tx.amountMinor)} · Cost{' '}
                        {formatCurrency(tx.supplierCostMinor)}
                      </p>
                    ) : (
                      tx.profitMinor !== undefined && (
                        <p
                          className={`tabular-nums text-[11px] ${
                            tx.profitMinor >= 0
                              ? 'text-emerald-600/80 dark:text-emerald-400/80'
                              : 'text-rose-600/80 dark:text-rose-400/80'
                          }`}
                        >
                          P/L {formatCurrency(tx.profitMinor, { showSign: true })}
                        </p>
                      )
                    )}
                  </div>

                  <button
                    type="button"
                    aria-label={
                      tx.kind === 'account_trade'
                        ? `Inspect ${tx.remark}`
                        : `Edit ${tx.remark}`
                    }
                    onClick={() => handleEdit(tx)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  >
                    {tx.kind === 'account_trade' ? (
                      <History className="h-4 w-4 text-cyan-500" />
                    ) : (
                      <Edit3 className="h-4 w-4" />
                    )}
                  </button>
                  {tx.kind !== 'account_trade' && (
                    <button
                      type="button"
                      aria-label={`Delete ${tx.remark}`}
                      onClick={() => {
                        if (tx.kind === 'opening_balance' && tx.convertedFromType) {
                          setModal({ type: 'opening_balance', openRemovalChoice: true });
                        } else {
                          setPendingDelete(tx);
                        }
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-xl text-rose-500 transition hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete record?"
        description={
          pendingDelete
            ? pendingDelete.kind === 'account_purchase' ||
              pendingDelete.kind === 'account_sale' ||
              pendingDelete.kind === 'account_resale'
              ? `Deleting "${pendingDelete.remark}" will remove the entire CODM account record.`
              : `Delete "${pendingDelete.remark}" (${formatCurrency(pendingDelete.amountMinor)})?`
            : ''
        }
        confirmLabel="Delete"
        destructive={true}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
