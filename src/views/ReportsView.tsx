import { useMemo, useState } from 'react';
import { MonthYearSwitcher } from '../components/MonthYearSwitcher';
import { useFinance } from '../context/FinanceContext';
import {
  calculateMonthlyComparison,
  calculateMonthlySummary,
  calculateYearMonthlyBreakdown,
  calculateYearlySummary,
} from '../lib/calculations';
import { formatCurrency } from '../lib/currency';
import { formatMonthYear, formatShortMonth, getPreviousMonth } from '../lib/dates';

export function ReportsView() {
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
    setSelectedPeriod,
  } = useFinance();

  const [reportMode, setReportMode] = useState<'monthly' | 'yearly'>('monthly');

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
      reportMode === 'monthly'
        ? calculateMonthlySummary(
            accounts,
            expenses,
            otherIncomes,
            selectedYear,
            selectedMonth,
            loanContext,
          )
        : calculateYearlySummary(
            accounts,
            expenses,
            otherIncomes,
            selectedYear,
            loanContext,
          ),
    [reportMode, accounts, expenses, otherIncomes, selectedYear, selectedMonth, loanContext],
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

  const yearlyBreakdown = useMemo(
    () =>
      calculateYearMonthlyBreakdown(
        accounts,
        expenses,
        otherIncomes,
        selectedYear,
        loanContext,
      ),
    [accounts, expenses, otherIncomes, selectedYear, loanContext],
  );

  const prevMonth = getPreviousMonth(selectedYear, selectedMonth);

  const comparisonRows = [
    { label: 'Closing Cash Balance', delta: comparison.closingCashBalance, invertColor: false },
    { label: 'Net Earnings', delta: comparison.netEarnings, invertColor: false },
    { label: 'Realized CODM Profit', delta: comparison.codmProfit, invertColor: false },
    { label: 'Cash Flow', delta: comparison.cashFlow, invertColor: false },
    { label: 'Personal Expenses', delta: comparison.expenses, invertColor: true },
    { label: 'Other Income', delta: comparison.otherIncome, invertColor: false },
  ];

  const maxAbsMonthlyNet = Math.max(
    1,
    ...yearlyBreakdown.map((m) => Math.abs(m.netEarningsMinor)),
  );

  return (
    <div className="animate-fade-in space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">
          Financial Reports
        </h2>
        <div className="grid shrink-0 grid-cols-2 rounded-2xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-[#111827]">
          <button
            type="button"
            onClick={() => setReportMode('monthly')}
            className={`min-h-[36px] rounded-xl px-3 text-xs font-semibold transition ${
              reportMode === 'monthly'
                ? 'bg-slate-900 text-white dark:bg-emerald-600'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setReportMode('yearly')}
            className={`min-h-[36px] rounded-xl px-3 text-xs font-semibold transition ${
              reportMode === 'yearly'
                ? 'bg-slate-900 text-white dark:bg-emerald-600'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Yearly
          </button>
        </div>
      </div>

      <MonthYearSwitcher mode={reportMode === 'monthly' ? 'month' : 'year'} />

      {/* Statement Card */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          {reportMode === 'monthly'
            ? `${formatMonthYear(selectedYear, selectedMonth)} Statement`
            : `${selectedYear} Annual Statement`}
        </h3>

        <dl className="mt-4 space-y-3 text-sm">
          <div className="space-y-2 rounded-2xl bg-slate-50 p-3.5 text-xs dark:bg-slate-900/60">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Cash Balances & Movement
            </p>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-600 dark:text-slate-300">Opening Cash Balance</dt>
              <dd
                className={`tabular-nums font-semibold ${
                  summary.openingCashBalanceMinor >= 0
                    ? 'text-slate-900 dark:text-slate-100'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(summary.openingCashBalanceMinor)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-600 dark:text-slate-300">Total Cash Received</dt>
              <dd className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                +{formatCurrency(summary.totalCashReceivedMinor)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-600 dark:text-slate-300">Total Cash Spent</dt>
              <dd className="tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                -{formatCurrency(summary.totalCashSpentMinor)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-600 dark:text-slate-300">Net Cash Movement</dt>
              <dd
                className={`tabular-nums font-semibold ${
                  summary.cashFlowMinor >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(summary.cashFlowMinor, { showSign: true })}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 pt-2 dark:border-slate-800">
              <dt className="font-semibold text-slate-900 dark:text-slate-100">
                Closing Cash Balance
              </dt>
              <dd
                className={`tabular-nums text-sm font-bold ${
                  summary.closingCashBalanceMinor >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(summary.closingCashBalanceMinor)}
              </dd>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              CODM Purchases (Personal Funds)
            </dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.personalFundedPurchasesMinor)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              CODM Purchases (Loan-Funded)
            </dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-sky-600 dark:text-sky-400">
              {formatCurrency(summary.borrowedFundedPurchasesMinor)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              Total CODM Account Investments
            </dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-slate-900 dark:text-slate-100">
              {formatCurrency(summary.accountInvestmentMinor)} ({summary.purchasedCount})
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              Reselling Supplier Payments
            </dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-slate-700 dark:text-slate-300">
              {formatCurrency(summary.resoldSupplierCostMinor)} ({summary.resoldCount})
            </dd>
          </div>
          {summary.tradeCount > 0 && (
            <div className="flex items-center justify-between gap-3">
              <dt className="min-w-0 text-slate-600 dark:text-slate-300">
                Account Trades ({summary.tradeCount})
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  +{formatCurrency(summary.tradeCashReceivedMinor)} cash ·{' '}
                  -{formatCurrency(summary.tradeCashPaidMinor)} extra paid
                </span>
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-semibold text-cyan-600 dark:text-cyan-400">
                {formatCurrency(summary.tradeRealizedProfitMinor, { showSign: true })}
              </dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">CODM Sales Revenue</dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-emerald-600 dark:text-emerald-400">
              {formatCurrency(summary.salesRevenueMinor)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              Purchased Account Profit / Loss
            </dt>
            <dd
              className={`tabular-nums shrink-0 text-right font-semibold ${
                summary.purchasedCodmProfitMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.purchasedCodmProfitMinor, { showSign: true })}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              Reselling Profit / Loss
            </dt>
            <dd
              className={`tabular-nums shrink-0 text-right font-semibold ${
                summary.resoldCodmProfitMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.resoldCodmProfitMinor, { showSign: true })}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">
              Combined CODM Profit / Loss
            </dt>
            <dd
              className={`tabular-nums shrink-0 text-right font-semibold ${
                summary.codmProfitMinor >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(summary.codmProfitMinor, { showSign: true })}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">Other Income</dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-emerald-600 dark:text-emerald-400">
              {formatCurrency(summary.otherIncomeMinor)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-slate-600 dark:text-slate-300">Personal Expenses</dt>
            <dd className="tabular-nums shrink-0 text-right font-semibold text-rose-600 dark:text-rose-400">
              -{formatCurrency(summary.expensesMinor)}
            </dd>
          </div>

          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <div className="flex items-center justify-between gap-3">
              <dt className="min-w-0 font-semibold text-slate-900 dark:text-slate-50">
                Net {reportMode === 'monthly' ? 'Monthly' : 'Annual'} Earnings
              </dt>
              <dd
                className={`tabular-nums shrink-0 text-right text-base font-bold ${
                  summary.netEarningsMinor >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(summary.netEarningsMinor, { showSign: true })}
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <dt className="min-w-0 text-slate-600 dark:text-slate-300">
                Loans Received (Principal)
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-semibold text-sky-600 dark:text-sky-400">
                +{formatCurrency(summary.loansReceivedMinor)} ({summary.loansReceivedCount})
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <dt className="min-w-0 text-slate-600 dark:text-slate-300">
                Loan Principal Repayments
                {summary.loanRepaymentsFromUnusedMinor > 0 && (
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    Unused loan {formatCurrency(summary.loanRepaymentsFromUnusedMinor)} · Other{' '}
                    {formatCurrency(summary.loanRepaymentsFromOtherMinor)}
                  </span>
                )}
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-semibold text-amber-600 dark:text-amber-400">
                -{formatCurrency(summary.loanRepaymentsMinor)} ({summary.loanRepaymentsCount})
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <dt className="min-w-0 font-medium text-slate-800 dark:text-slate-200">
                {reportMode === 'monthly' ? 'Monthly' : 'Annual'} Cash Flow
              </dt>
              <dd
                className={`tabular-nums shrink-0 text-right font-semibold ${
                  summary.cashFlowMinor >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(summary.cashFlowMinor, { showSign: true })}
              </dd>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Inventory & Liabilities (Period End)
            </p>
            <div className="flex items-center justify-between gap-3">
              <dt className="min-w-0 text-slate-600 dark:text-slate-300">
                Personal Capital in Unsold Accounts
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-semibold text-slate-900 dark:text-slate-100">
                {formatCurrency(summary.unsoldPersonalCapitalMinor)}
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <dt className="min-w-0 text-slate-600 dark:text-slate-300">
                Borrowed Capital in Unsold Accounts
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-semibold text-sky-600 dark:text-sky-400">
                {formatCurrency(summary.unsoldBorrowedCapitalMinor)}
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <dt className="min-w-0 font-medium text-slate-800 dark:text-slate-200">
                Total Unsold Inventory Cost
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-semibold text-amber-600 dark:text-amber-400">
                {formatCurrency(summary.unsoldInventoryValueMinor)} ({summary.unsoldInventoryCount})
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <dt className="min-w-0 font-medium text-slate-800 dark:text-slate-200">
                Outstanding Debt (Period End)
              </dt>
              <dd className="tabular-nums shrink-0 text-right font-bold text-amber-600 dark:text-amber-400">
                {formatCurrency(summary.outstandingDebtAsOfPeriodEndMinor)} (
                {summary.outstandingLoansCountAsOfPeriodEnd})
              </dd>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 border-t border-slate-100 pt-2 dark:border-slate-800">
              <dt className="min-w-0 font-semibold text-slate-900 dark:text-slate-100">
                Net Position (Period End)
              </dt>
              <dd
                className={`tabular-nums shrink-0 text-right font-bold ${
                  summary.closingCashBalanceMinor +
                    summary.unsoldInventoryValueMinor -
                    summary.outstandingDebtAsOfPeriodEndMinor >=
                  0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(
                  summary.closingCashBalanceMinor +
                    summary.unsoldInventoryValueMinor -
                    summary.outstandingDebtAsOfPeriodEndMinor,
                )}
              </dd>
            </div>
          </div>
        </dl>
      </section>

      {reportMode === 'monthly' ? (
        <section className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Compared to {formatMonthYear(prevMonth.year, prevMonth.month)}
          </h3>
          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800/80">
            {comparisonRows.map((row) => {
              const positiveIsGood = row.invertColor
                ? row.delta.diffMinor <= 0
                : row.delta.diffMinor >= 0;
              return (
                <div
                  key={row.label}
                  className="flex items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      {row.label}
                    </p>
                    <p className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                      Prev: {formatCurrency(row.delta.previousMinor)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={`tabular-nums font-semibold ${
                        positiveIsGood
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(row.delta.diffMinor, { showSign: true })}
                    </p>
                    {row.delta.percentChange !== null && (
                      <p className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                        {row.delta.percentChange > 0 ? '+' : ''}
                        {row.delta.percentChange}%
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        <section className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
          <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
            {selectedYear} Monthly Breakdown
          </h3>
          <div className="space-y-2.5">
            {yearlyBreakdown.map((m) => {
              const pct = Math.round((Math.abs(m.netEarningsMinor) / maxAbsMonthlyNet) * 100);
              const positive = m.netEarningsMinor >= 0;
              return (
                <button
                  key={m.month}
                  type="button"
                  onClick={() => {
                    setSelectedPeriod(selectedYear, m.month);
                    setReportMode('monthly');
                  }}
                  className="w-full rounded-2xl p-2 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {formatShortMonth(m.month)}
                    </span>
                    <span
                      className={`tabular-nums font-semibold ${
                        positive
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(m.netEarningsMinor, { showSign: true })}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all ${
                        positive ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                      style={{ width: `${Math.max(pct, m.netEarningsMinor === 0 ? 0 : 4)}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
