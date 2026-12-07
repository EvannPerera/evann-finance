import { useMemo } from 'react';
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Coins,
  Gamepad2,
  Landmark,
  Package,
  Plus,
  Repeat,
  TrendingDown,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { MonthYearSwitcher } from '../components/MonthYearSwitcher';
import { useFinance } from '../context/FinanceContext';
import {
  buildUnifiedTransactions,
  calculateMonthlyComparison,
  calculateMonthlySummary,
  canTradeAccount,
} from '../lib/calculations';
import { formatCurrency } from '../lib/currency';
import { formatLocalDateTime, formatMonthYear } from '../lib/dates';

export function HomeView() {
  const {
    accounts,
    accountTrades,
    expenses,
    otherIncomes,
    openingBalances,
    activeOpeningBalance,
    cashPosition,
    loans,
    loanRepayments,
    accountFundingAllocations,
    selectedYear,
    selectedMonth,
    setModal,
    setActiveTab,
    setAccountsFilter,
    openUnsoldAccounts,
    openLoansTab,
  } = useFinance();

  const loanContext = useMemo(
    () => ({
      loans,
      repayments: loanRepayments,
      allocations: accountFundingAllocations,
      trades: accountTrades,
      openingBalances,
    }),
    [loans, loanRepayments, accountFundingAllocations, accountTrades, openingBalances],
  );

  const summary = useMemo(
    () =>
      calculateMonthlySummary(
        accounts,
        expenses,
        otherIncomes,
        selectedYear,
        selectedMonth,
        loanContext,
      ),
    [accounts, expenses, otherIncomes, selectedYear, selectedMonth, loanContext],
  );

  const comparison = useMemo(
    () =>
      calculateMonthlyComparison(
        accounts,
        expenses,
        otherIncomes,
        selectedYear,
        selectedMonth,
        loanContext,
      ),
    [accounts, expenses, otherIncomes, selectedYear, selectedMonth, loanContext],
  );

  const recentTransactions = useMemo(
    () => buildUnifiedTransactions(accounts, expenses, otherIncomes, loanContext).slice(0, 6),
    [accounts, expenses, otherIncomes, loanContext],
  );

  const accountById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );
  const expenseById = useMemo(
    () => new Map(expenses.map((e) => [e.id, e])),
    [expenses],
  );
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
  const tradableAccounts = useMemo(
    () => accounts.filter((a) => canTradeAccount(a)),
    [accounts],
  );

  const handleOpenTransaction = (kind: string, sourceId: string) => {
    if (kind === 'opening_balance') {
      setModal({ type: 'opening_balance' });
      return;
    }
    if (kind === 'account_trade') {
      const trade = tradeById.get(sourceId);
      if (trade) {
        setModal({ type: 'trade_history', chainId: trade.chainId });
      }
      return;
    }
    if (
      kind === 'account_purchase' ||
      kind === 'account_sale' ||
      kind === 'account_resale'
    ) {
      const account = accountById.get(sourceId);
      if (account) setModal({ type: 'edit_account', account });
    } else if (kind === 'loan_received') {
      const loan = loanById.get(sourceId);
      if (loan) setModal({ type: 'edit_loan', loan });
    } else if (kind === 'loan_repayment') {
      const repayment = repaymentById.get(sourceId);
      if (repayment) setModal({ type: 'edit_repayment', repayment });
    } else if (kind === 'expense') {
      const expense = expenseById.get(sourceId);
      if (expense) setModal({ type: 'edit_expense', expense });
    } else if (kind === 'income') {
      const income = incomeById.get(sourceId);
      if (income) setModal({ type: 'edit_income', income });
    }
  };

  const cashPositive = cashPosition.availableCashMinor >= 0;
  const closingPositive = summary.closingCashBalanceMinor >= 0;
  const earningsPositive = summary.netEarningsMinor >= 0;
  const earningsDiff = comparison.netEarnings.diffMinor;

  return (
    <div className="animate-fade-in space-y-5">
      <MonthYearSwitcher mode="month" />

      {/* Primary Hero Card: Current Available Cash & Selected Month Summary */}
      <section
        aria-label="Available cash balance"
        className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-gradient-to-br dark:from-[#111827] dark:to-[#0f172a]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Available Cash Balance
              </p>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                All-Time Right Now
              </span>
            </div>
            <p
              data-testid="available-cash-value"
              className={`tabular-nums mt-1.5 break-words text-2xl font-bold tracking-tight sm:text-3xl ${
                cashPositive
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(cashPosition.availableCashMinor)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                cashPositive
                  ? 'bg-emerald-500/15 text-emerald-500'
                  : 'bg-rose-500/15 text-rose-500'
              }`}
            >
              <Wallet className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0 space-y-0.5">
            <span className="tabular-nums block text-slate-500 dark:text-slate-400">
              Closing Balance ({formatMonthYear(selectedYear, selectedMonth)}):{' '}
              <strong
                data-testid="month-closing-balance"
                className={
                  closingPositive
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }
              >
                {formatCurrency(summary.closingCashBalanceMinor)}
              </strong>
            </span>
            {cashPosition.futureScheduledCount > 0 && (
              <span className="tabular-nums block text-[11px] text-slate-500 dark:text-slate-400">
                Excludes {cashPosition.futureScheduledCount} future-dated entry (
                {formatCurrency(cashPosition.futureScheduledNetMinor, { showSign: true })})
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setModal({ type: 'opening_balance' })}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-2.5 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-500/20 dark:text-emerald-300"
          >
            {activeOpeningBalance
              ? `Edit Opening (${formatCurrency(activeOpeningBalance.amountMinor, { compact: true })})`
              : 'Set Opening Balance'}
          </button>
        </div>

        {/* Selected Month Cash Flow Overview */}
        <div className="mt-3.5 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3 text-xs sm:grid-cols-4 dark:border-slate-800/80">
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Opening Balance
            </span>
            <span
              className={`tabular-nums mt-0.5 block break-words font-semibold ${
                summary.openingCashBalanceMinor >= 0
                  ? 'text-slate-900 dark:text-slate-100'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.openingCashBalanceMinor)}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Cash Received
            </span>
            <span className="tabular-nums mt-0.5 block break-words font-semibold text-emerald-600 dark:text-emerald-400">
              +{formatCurrency(summary.totalCashReceivedMinor)}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Cash Spent
            </span>
            <span className="tabular-nums mt-0.5 block break-words font-semibold text-rose-600 dark:text-rose-400">
              -{formatCurrency(summary.totalCashSpentMinor)}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Net Cash Flow
            </span>
            <span
              className={`tabular-nums mt-0.5 block break-words font-bold ${
                summary.cashFlowMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.cashFlowMinor, { showSign: true })}
            </span>
          </div>
        </div>
      </section>

      {/* Quick Actions */}
      <section aria-label="Quick actions" className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => setModal({ type: 'buy_account' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-emerald-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              <Gamepad2 className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Buy Account
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModal({ type: 'resell_account' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-indigo-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-500">
              <Repeat className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Resell Account
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (tradableAccounts.length === 1) {
                setModal({ type: 'trade_account', account: tradableAccounts[0] });
              } else {
                setAccountsFilter('unsold');
                setActiveTab('accounts');
              }
            }}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-cyan-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-600 dark:text-cyan-400">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Trade Account
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModal({ type: 'take_loan' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-sky-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/15 text-sky-500">
              <Landmark className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Take Loan
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModal({ type: 'repay_loan' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-amber-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
              <Coins className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Repay Loan
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModal({ type: 'add_expense' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-rose-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-500/15 text-rose-500">
              <ArrowUpRight className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Add Expense
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModal({ type: 'add_income' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-emerald-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500">
              <Plus className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Add Income
            </span>
          </button>

          <button
            type="button"
            onClick={() => setModal({ type: 'opening_balance' })}
            className="flex min-h-[68px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-xs transition hover:border-emerald-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-500">
              <Wallet className="h-4 w-4" />
            </div>
            <span className="mt-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              Opening Balance
            </span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={openUnsoldAccounts}
            className="flex min-h-[54px] items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-left shadow-xs transition hover:border-amber-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
                <Package className="h-4 w-4" />
              </div>
              <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                Unsold Accounts
              </span>
            </div>
            <span className="tabular-nums shrink-0 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
              {summary.unsoldInventoryCount}
            </span>
          </button>

          <button
            type="button"
            onClick={openLoansTab}
            className="flex min-h-[54px] items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-left shadow-xs transition hover:border-sky-500/40 active:scale-[0.98] dark:border-slate-800 dark:bg-[#111827]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-500">
                <Landmark className="h-4 w-4" />
              </div>
              <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                Debt Balance
              </span>
            </div>
            <span className="tabular-nums shrink-0 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
              {formatCurrency(summary.outstandingDebtAsOfPeriodEndMinor, { compact: true })}
            </span>
          </button>
        </div>
      </section>

      {/* Monthly Financial Metrics Grid */}
      <section aria-label="Monthly breakdown" className="grid grid-cols-2 gap-2.5">
        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-[#111827]">
          <div className="flex items-center justify-between gap-1">
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">Net Earnings</p>
            {earningsPositive ? (
              <TrendingUp className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            ) : (
              <TrendingDown className="h-3.5 w-3.5 shrink-0 text-rose-500" />
            )}
          </div>
          <p
            className={`tabular-nums mt-1 break-words text-sm font-bold sm:text-base ${
              earningsPositive
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCurrency(summary.netEarningsMinor, { showSign: true })}
          </p>
          <p className="tabular-nums mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {formatCurrency(earningsDiff, { showSign: true })} vs prev month
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-[#111827]">
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">CODM Purchases</p>
          <p className="tabular-nums mt-1 break-words text-sm font-bold text-slate-900 sm:text-base dark:text-slate-100">
            {formatCurrency(summary.accountInvestmentMinor)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {summary.borrowedFundedPurchasesMinor > 0
              ? `Personal ${formatCurrency(summary.personalFundedPurchasesMinor, { compact: true })} · Loan ${formatCurrency(summary.borrowedFundedPurchasesMinor, { compact: true })}`
              : `${summary.purchasedCount} bought this month`}
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-[#111827]">
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">CODM Sales Revenue</p>
          <p className="tabular-nums mt-1 break-words text-sm font-bold text-emerald-600 sm:text-base dark:text-emerald-400">
            {formatCurrency(summary.salesRevenueMinor)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {summary.soldCount} sold / resold
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-[#111827]">
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">Realized CODM P/L</p>
          <p
            className={`tabular-nums mt-1 break-words text-sm font-bold sm:text-base ${
              summary.codmProfitMinor >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCurrency(summary.codmProfitMinor, { showSign: true })}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Combined CODM profit
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-[#111827]">
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">Personal Expenses</p>
          <p className="tabular-nums mt-1 break-words text-sm font-bold text-rose-600 sm:text-base dark:text-rose-400">
            {formatCurrency(summary.expensesMinor)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {summary.expensesCount} entries · Other Inc {formatCurrency(summary.otherIncomeMinor, { compact: true })}
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-[#111827]">
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">Unsold Capital</p>
          <p className="tabular-nums mt-1 break-words text-sm font-bold text-amber-600 sm:text-base dark:text-amber-400">
            {formatCurrency(summary.unsoldInventoryValueMinor)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {summary.unsoldBorrowedCapitalMinor > 0
              ? `Personal ${formatCurrency(summary.unsoldPersonalCapitalMinor, { compact: true })} · Borrowed ${formatCurrency(summary.unsoldBorrowedCapitalMinor, { compact: true })}`
              : `${summary.unsoldInventoryCount} unsold at period end`}
          </p>
        </div>
      </section>

      {/* Cash Spending Breakdown */}
      <section
        aria-label="Cash spending summary"
        className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
      >
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Cash Spending · {formatMonthYear(selectedYear, selectedMonth)}
          </h2>
          <span className="tabular-nums text-xs font-bold text-rose-600 dark:text-rose-400">
            Total -{formatCurrency(summary.totalCashSpentMinor)}
          </span>
        </div>
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-300">CODM Account Purchases</span>
            <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.accountInvestmentMinor)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-300">Personal Expenses</span>
            <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.expensesMinor)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-300">Supplier Resale Payments</span>
            <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.resoldSupplierCostMinor)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-300">Trade-In Extra Cash Paid</span>
            <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.tradeCashPaidMinor)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-300">Loan Repayments</span>
            <span className="tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.loanRepaymentsMinor)}
            </span>
          </div>
        </div>
        <p className="mt-2.5 text-[11px] text-slate-500 dark:text-slate-400">
          Purchases and expenses reduce available cash immediately without counting unsold inventory as trading losses.
        </p>
      </section>

      {/* Secondary Financial Position */}
      <section
        aria-label="Financial position"
        className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
      >
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Financial Position (Current)
          </h2>
          <span
            className={`tabular-nums text-xs font-bold ${
              cashPosition.netFinancialPositionMinor >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            Net {formatCurrency(cashPosition.netFinancialPositionMinor)}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Available Cash
            </span>
            <span
              className={`tabular-nums mt-0.5 block break-words font-semibold ${
                cashPosition.availableCashMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(cashPosition.availableCashMinor, { compact: true })}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Inventory Value
            </span>
            <span className="tabular-nums mt-0.5 block break-words font-semibold text-amber-600 dark:text-amber-400">
              {formatCurrency(cashPosition.unsoldInventoryValueMinor, { compact: true })}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Loan Debt
            </span>
            <span className="tabular-nums mt-0.5 block break-words font-semibold text-rose-600 dark:text-rose-400">
              -{formatCurrency(cashPosition.outstandingLoanDebtMinor, { compact: true })}
            </span>
          </div>
        </div>
      </section>

      {/* Compact Monthly CODM Profit Breakdown */}
      <section
        aria-label="CODM profit breakdown"
        className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
      >
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            CODM Profit Breakdown
          </h2>
          <div className="flex items-center gap-1.5">
            {summary.tradeCount > 0 && (
              <span className="tabular-nums rounded-full bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-700 dark:text-cyan-300">
                {summary.tradeCount} {summary.tradeCount === 1 ? 'trade' : 'trades'}
              </span>
            )}
            <span className="tabular-nums rounded-full bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
              {summary.resoldCount} resold
            </span>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Purchased P/L
            </span>
            <span
              className={`tabular-nums mt-0.5 block break-words font-semibold ${
                summary.purchasedCodmProfitMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.purchasedCodmProfitMinor, { showSign: true })}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Reselling P/L
            </span>
            <span
              className={`tabular-nums mt-0.5 block break-words font-semibold ${
                summary.resoldCodmProfitMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.resoldCodmProfitMinor, { showSign: true })}
            </span>
          </div>
          <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
            <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
              Combined P/L
            </span>
            <span
              className={`tabular-nums mt-0.5 block break-words font-bold ${
                summary.codmProfitMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.codmProfitMinor, { showSign: true })}
            </span>
          </div>
        </div>
      </section>

      {/* Compact Monthly Loans & Debt Snapshot */}
      {(summary.loansReceivedMinor > 0 ||
        summary.loanRepaymentsMinor > 0 ||
        summary.outstandingDebtAsOfPeriodEndMinor > 0) && (
        <section
          aria-label="Loans summary"
          className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Loans & Liabilities
            </h2>
            <button
              type="button"
              onClick={openLoansTab}
              className="text-xs font-semibold text-sky-600 hover:underline dark:text-sky-400"
            >
              Manage loans
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
              <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                Received
              </span>
              <span className="tabular-nums mt-0.5 block break-words font-semibold text-sky-600 dark:text-sky-400">
                {formatCurrency(summary.loansReceivedMinor)}
              </span>
            </div>
            <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
              <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                Repaid
              </span>
              <span className="tabular-nums mt-0.5 block break-words font-semibold text-slate-700 dark:text-slate-200">
                {formatCurrency(summary.loanRepaymentsMinor)}
              </span>
            </div>
            <div className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-900/60">
              <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                Period-End Debt
              </span>
              <span className="tabular-nums mt-0.5 block break-words font-bold text-amber-600 dark:text-amber-400">
                {formatCurrency(summary.outstandingDebtAsOfPeriodEndMinor)}
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Recent Transactions */}
      <section className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#111827]">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-slate-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent Activity
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('transactions')}
            className="text-xs font-semibold text-emerald-600 hover:underline dark:text-emerald-400"
          >
            View all
          </button>
        </div>

        {recentTransactions.length === 0 ? (
          <div className="rounded-2xl bg-slate-50 px-4 py-8 text-center dark:bg-slate-900/60">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No records yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Use the quick actions above to log your first account purchase, resale, expense, or income.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {recentTransactions.map((tx) => {
              const isInflow = tx.signedCashFlowMinor >= 0;
              const kindLabel =
                tx.kind === 'opening_balance'
                  ? 'Opening Balance'
                  : tx.kind === 'account_purchase'
                    ? 'Account Purchase'
                    : tx.kind === 'account_sale'
                      ? 'Account Sale'
                      : tx.kind === 'account_resale'
                        ? 'Resold Account'
                        : tx.kind === 'account_trade'
                          ? 'Account Trade'
                          : tx.kind === 'loan_received'
                            ? 'Loan Received'
                            : tx.kind === 'loan_repayment'
                              ? 'Loan Repayment'
                              : tx.kind === 'expense'
                                ? 'Expense'
                                : 'Other Income';

              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => handleOpenTransaction(tx.kind, tx.sourceId)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left transition hover:bg-slate-50/70 active:scale-[0.99] dark:hover:bg-slate-800/40"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        tx.kind === 'account_resale'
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
                      {tx.kind === 'account_resale' ? (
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
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                        {tx.remark}
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {kindLabel} · {formatLocalDateTime(tx.occurredAt)}
                      </p>
                    </div>
                  </div>
                  <div className="max-w-[46%] shrink-0 text-right">
                    <p
                      className={`tabular-nums break-words text-sm font-semibold ${
                        isInflow
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(tx.signedCashFlowMinor, { showSign: true })}
                    </p>
                    {tx.kind === 'account_resale' && tx.supplierCostMinor !== undefined ? (
                      <p className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        Sale {formatCurrency(tx.amountMinor)}
                      </p>
                    ) : (
                      tx.profitMinor !== undefined && (
                        <p
                          className={`tabular-nums text-[11px] font-medium ${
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
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
