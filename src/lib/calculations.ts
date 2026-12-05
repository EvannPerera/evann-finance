import type {
  CodmAccount,
  MetricDelta,
  MonthlyComparison,
  OtherIncome,
  Expense,
  PeriodSummary,
  UnifiedTransaction,
} from '../types/finance';
import {
  getLocalMonthEndMs,
  getLocalYearEndMs,
  getPreviousMonth,
  isInLocalMonth,
  isInLocalYear,
} from './dates';

export function isResoldAccount(account: Pick<CodmAccount, 'tradeType'>): boolean {
  return (account.tradeType ?? 'purchased') === 'resold';
}

/**
 * Computes realized profit or loss in minor units for a sold or resold CODM account.
 * Returns null if the account is still unsold.
 */
export function getAccountProfitMinor(account: CodmAccount): number | null {
  if (account.status !== 'sold' || account.sellingAmountMinor === null) {
    return null;
  }
  return account.sellingAmountMinor - account.purchaseAmountMinor;
}

function isAccountUnsoldAsOf(account: CodmAccount, periodEndMs: number): boolean {
  // Reselling records never enter unsold inventory
  if (isResoldAccount(account)) {
    return false;
  }

  const purchasedMs = new Date(account.purchasedAt).getTime();
  if (Number.isNaN(purchasedMs) || purchasedMs > periodEndMs) {
    return false;
  }

  if (account.status === 'unsold' || account.soldAt === null) {
    return true;
  }

  const soldMs = new Date(account.soldAt).getTime();
  if (Number.isNaN(soldMs)) {
    return true;
  }

  return soldMs > periodEndMs;
}

function summarizePeriod(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  matchesPeriod: (timestamp: string) => boolean,
  periodEndMs: number,
): PeriodSummary {
  const activeAccounts = accounts.filter((a) => !a.deletedAt);
  const activeExpenses = expenses.filter((e) => !e.deletedAt);
  const activeIncomes = otherIncomes.filter((i) => !i.deletedAt);

  let accountInvestmentMinor = 0;
  let purchasedCount = 0;
  let resoldSupplierCostMinor = 0;
  let resoldCount = 0;
  let salesRevenueMinor = 0;
  let soldCount = 0;
  let purchasedCodmProfitMinor = 0;
  let resoldCodmProfitMinor = 0;
  let unsoldInventoryValueMinor = 0;
  let unsoldInventoryCount = 0;

  for (const acc of activeAccounts) {
    if (isResoldAccount(acc)) {
      const eventAt = acc.soldAt ?? acc.purchasedAt;
      if (acc.sellingAmountMinor !== null && matchesPeriod(eventAt)) {
        salesRevenueMinor += acc.sellingAmountMinor;
        resoldSupplierCostMinor += acc.purchaseAmountMinor;
        resoldCodmProfitMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
        resoldCount += 1;
        soldCount += 1;
      }
      continue;
    }

    // Standard purchased account
    if (matchesPeriod(acc.purchasedAt)) {
      accountInvestmentMinor += acc.purchaseAmountMinor;
      purchasedCount += 1;
    }

    if (
      acc.status === 'sold' &&
      acc.soldAt !== null &&
      acc.sellingAmountMinor !== null &&
      matchesPeriod(acc.soldAt)
    ) {
      salesRevenueMinor += acc.sellingAmountMinor;
      purchasedCodmProfitMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
      soldCount += 1;
    }

    if (isAccountUnsoldAsOf(acc, periodEndMs)) {
      unsoldInventoryValueMinor += acc.purchaseAmountMinor;
      unsoldInventoryCount += 1;
    }
  }

  const codmProfitMinor = purchasedCodmProfitMinor + resoldCodmProfitMinor;

  let otherIncomeMinor = 0;
  let otherIncomeCount = 0;
  for (const inc of activeIncomes) {
    if (matchesPeriod(inc.occurredAt)) {
      otherIncomeMinor += inc.amountMinor;
      otherIncomeCount += 1;
    }
  }

  let expensesMinor = 0;
  let expensesCount = 0;
  for (const exp of activeExpenses) {
    if (matchesPeriod(exp.occurredAt)) {
      expensesMinor += exp.amountMinor;
      expensesCount += 1;
    }
  }

  const netEarningsMinor = codmProfitMinor + otherIncomeMinor - expensesMinor;
  const cashFlowMinor =
    salesRevenueMinor +
    otherIncomeMinor -
    accountInvestmentMinor -
    resoldSupplierCostMinor -
    expensesMinor;

  return {
    accountInvestmentMinor,
    purchasedCount,
    resoldSupplierCostMinor,
    resoldCount,
    salesRevenueMinor,
    soldCount,
    purchasedCodmProfitMinor,
    resoldCodmProfitMinor,
    codmProfitMinor,
    otherIncomeMinor,
    otherIncomeCount,
    expensesMinor,
    expensesCount,
    netEarningsMinor,
    cashFlowMinor,
    unsoldInventoryValueMinor,
    unsoldInventoryCount,
  };
}

/**
 * Calculates accurate financial summary for a specific local calendar month (1-12).
 */
export function calculateMonthlySummary(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  year: number,
  month: number,
): PeriodSummary {
  return summarizePeriod(
    accounts,
    expenses,
    otherIncomes,
    (ts) => isInLocalMonth(ts, year, month),
    getLocalMonthEndMs(year, month),
  );
}

/**
 * Calculates accurate financial summary for an entire local calendar year.
 */
export function calculateYearlySummary(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  year: number,
): PeriodSummary {
  return summarizePeriod(
    accounts,
    expenses,
    otherIncomes,
    (ts) => isInLocalYear(ts, year),
    getLocalYearEndMs(year),
  );
}

/**
 * Calculates all 12 monthly summaries for a given year (index 0 = Jan, 11 = Dec).
 */
export function calculateYearMonthlyBreakdown(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  year: number,
): Array<PeriodSummary & { month: number }> {
  const result: Array<PeriodSummary & { month: number }> = [];
  for (let m = 1; m <= 12; m += 1) {
    result.push({
      month: m,
      ...calculateMonthlySummary(accounts, expenses, otherIncomes, year, m),
    });
  }
  return result;
}

function buildDelta(currentMinor: number, previousMinor: number): MetricDelta {
  const diffMinor = currentMinor - previousMinor;
  const percentChange =
    previousMinor === 0
      ? null
      : Math.round((diffMinor / Math.abs(previousMinor)) * 1000) / 10;

  return {
    currentMinor,
    previousMinor,
    diffMinor,
    percentChange,
  };
}

/**
 * Compares the selected month's metrics against the immediately preceding local month.
 */
export function calculateMonthlyComparison(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  year: number,
  month: number,
): MonthlyComparison {
  const prev = getPreviousMonth(year, month);
  const currSummary = calculateMonthlySummary(accounts, expenses, otherIncomes, year, month);
  const prevSummary = calculateMonthlySummary(
    accounts,
    expenses,
    otherIncomes,
    prev.year,
    prev.month,
  );

  return {
    codmProfit: buildDelta(currSummary.codmProfitMinor, prevSummary.codmProfitMinor),
    netEarnings: buildDelta(currSummary.netEarningsMinor, prevSummary.netEarningsMinor),
    cashFlow: buildDelta(currSummary.cashFlowMinor, prevSummary.cashFlowMinor),
    expenses: buildDelta(currSummary.expensesMinor, prevSummary.expensesMinor),
    otherIncome: buildDelta(currSummary.otherIncomeMinor, prevSummary.otherIncomeMinor),
    accountInvestment: buildDelta(
      currSummary.accountInvestmentMinor,
      prevSummary.accountInvestmentMinor,
    ),
    salesRevenue: buildDelta(currSummary.salesRevenueMinor, prevSummary.salesRevenueMinor),
  };
}

/**
 * Builds a unified chronological ledger of all financial events (account purchases, account sales,
 * account resales, personal expenses, and other income) sorted newest-first.
 */
export function buildUnifiedTransactions(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
): UnifiedTransaction[] {
  const items: UnifiedTransaction[] = [];

  for (const acc of accounts) {
    if (acc.deletedAt) continue;

    if (isResoldAccount(acc)) {
      if (acc.sellingAmountMinor !== null) {
        const netMinor = acc.sellingAmountMinor - acc.purchaseAmountMinor;
        items.push({
          id: `resale:${acc.id}`,
          sourceId: acc.id,
          kind: 'account_resale',
          remark: acc.remark,
          amountMinor: acc.sellingAmountMinor,
          supplierCostMinor: acc.purchaseAmountMinor,
          signedCashFlowMinor: netMinor,
          profitMinor: netMinor,
          occurredAt: acc.soldAt ?? acc.purchasedAt,
          syncStatus: acc.syncStatus,
        });
      }
      continue;
    }

    items.push({
      id: `purchase:${acc.id}`,
      sourceId: acc.id,
      kind: 'account_purchase',
      remark: acc.remark,
      amountMinor: acc.purchaseAmountMinor,
      signedCashFlowMinor: -acc.purchaseAmountMinor,
      occurredAt: acc.purchasedAt,
      syncStatus: acc.syncStatus,
    });

    if (acc.status === 'sold' && acc.soldAt !== null && acc.sellingAmountMinor !== null) {
      items.push({
        id: `sale:${acc.id}`,
        sourceId: acc.id,
        kind: 'account_sale',
        remark: acc.remark,
        amountMinor: acc.sellingAmountMinor,
        signedCashFlowMinor: acc.sellingAmountMinor,
        profitMinor: acc.sellingAmountMinor - acc.purchaseAmountMinor,
        occurredAt: acc.soldAt,
        syncStatus: acc.syncStatus,
      });
    }
  }

  for (const exp of expenses) {
    if (exp.deletedAt) continue;
    items.push({
      id: `expense:${exp.id}`,
      sourceId: exp.id,
      kind: 'expense',
      remark: exp.remark,
      amountMinor: exp.amountMinor,
      signedCashFlowMinor: -exp.amountMinor,
      occurredAt: exp.occurredAt,
      syncStatus: exp.syncStatus,
    });
  }

  for (const inc of otherIncomes) {
    if (inc.deletedAt) continue;
    items.push({
      id: `income:${inc.id}`,
      sourceId: inc.id,
      kind: 'income',
      remark: inc.remark,
      amountMinor: inc.amountMinor,
      signedCashFlowMinor: inc.amountMinor,
      occurredAt: inc.occurredAt,
      syncStatus: inc.syncStatus,
    });
  }

  items.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
  return items;
}
