import type {
  AccountFundingAllocation,
  CodmAccount,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
  LoanStatus,
  LoanSummary,
  MetricDelta,
  MonthlyComparison,
  OtherIncome,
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

export interface LoanCalculationContext {
  loans?: Loan[];
  repayments?: LoanRepayment[];
  allocations?: AccountFundingAllocation[];
}

export function isResoldAccount(account: Pick<CodmAccount, 'tradeType'>): boolean {
  return (account.tradeType ?? 'purchased') === 'resold';
}

export function getLocalTodayDateString(now: Date = new Date()): string {
  const yyyy = String(now.getFullYear()).padStart(4, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function deriveLoanStatus(
  principalAmountMinor: number,
  repaidMinor: number,
): LoanStatus {
  if (repaidMinor >= principalAmountMinor) {
    return 'paid';
  }
  if (repaidMinor > 0) {
    return 'partially_paid';
  }
  return 'active';
}

export interface AccountFundingBreakdown {
  fundingSource: FundingSource;
  borrowedMinor: number;
  personalMinor: number;
  items: Array<{
    allocation: AccountFundingAllocation;
    loan?: Loan;
  }>;
}

export function getAccountFundingBreakdown(
  account: CodmAccount,
  allocations: AccountFundingAllocation[],
  loans: Loan[] = [],
): AccountFundingBreakdown {
  if (isResoldAccount(account)) {
    return {
      fundingSource: 'personal',
      borrowedMinor: 0,
      personalMinor: 0,
      items: [],
    };
  }

  const loanMap = new Map(loans.filter((l) => !l.deletedAt).map((l) => [l.id, l]));
  const accAllocs = allocations.filter(
    (a) => !a.deletedAt && a.accountId === account.id && loanMap.has(a.loanId),
  );
  const rawBorrowed = accAllocs.reduce((sum, a) => sum + a.amountMinor, 0);
  const borrowedMinor = Math.min(account.purchaseAmountMinor, rawBorrowed);
  const personalMinor = Math.max(0, account.purchaseAmountMinor - borrowedMinor);

  const derivedSource: FundingSource =
    borrowedMinor === 0
      ? 'personal'
      : borrowedMinor >= account.purchaseAmountMinor
        ? 'borrowed'
        : 'mixed';

  return {
    fundingSource: derivedSource,
    borrowedMinor,
    personalMinor,
    items: accAllocs.map((allocation) => ({
      allocation,
      loan: loanMap.get(allocation.loanId),
    })),
  };
}

export function getRepaymentFundingSplit(
  rep: Pick<LoanRepayment, 'amountMinor' | 'unusedBorrowedMinor' | 'otherFundsMinor'>,
): { unusedBorrowedMinor: number; otherFundsMinor: number } {
  const unused = Math.max(0, Math.min(rep.amountMinor, rep.unusedBorrowedMinor ?? 0));
  const other = rep.amountMinor - unused;
  return { unusedBorrowedMinor: unused, otherFundsMinor: other };
}

/**
 * Computes per-loan totals:
 * - repaidMinor: total valid principal repayments made so far.
 * - repaidFromUnusedMinor: repayments funded by returning previously unused borrowed cash.
 * - repaidFromOtherMinor: repayments funded by personal money or sales proceeds.
 * - outstandingMinor: remaining debt (principal - repaidMinor).
 * - allocatedMinor: historically allocated principal across CODM purchases (never restored by sales/repayments).
 * - availableMinor: remaining unused borrowing funds = max(0, principal - allocatedMinor - repaidFromUnusedMinor).
 */
export function buildLoanSummaries(
  loans: Loan[],
  repayments: LoanRepayment[],
  allocations: AccountFundingAllocation[],
  accounts: CodmAccount[] = [],
  todayDateStr: string = getLocalTodayDateString(),
): LoanSummary[] {
  const activeLoans = loans.filter((l) => !l.deletedAt);
  const activeAccountsMap = new Map(
    accounts.filter((a) => !a.deletedAt).map((a) => [a.id, a]),
  );

  const repaymentsByLoan = new Map<string, LoanRepayment[]>();
  for (const rep of repayments) {
    if (rep.deletedAt) continue;
    const list = repaymentsByLoan.get(rep.loanId) ?? [];
    list.push(rep);
    repaymentsByLoan.set(rep.loanId, list);
  }

  const allocsByLoan = new Map<string, AccountFundingAllocation[]>();
  for (const alloc of allocations) {
    if (alloc.deletedAt) continue;
    if (accounts.length > 0 && !activeAccountsMap.has(alloc.accountId)) {
      continue;
    }
    const list = allocsByLoan.get(alloc.loanId) ?? [];
    list.push(alloc);
    allocsByLoan.set(alloc.loanId, list);
  }

  return activeLoans
    .map((loan) => {
      const loanReps = [...(repaymentsByLoan.get(loan.id) ?? [])].sort(
        (a, b) => new Date(b.repaidAt).getTime() - new Date(a.repaidAt).getTime(),
      );
      let repaidMinor = 0;
      let repaidFromUnusedMinor = 0;
      let repaidFromOtherMinor = 0;
      for (const r of loanReps) {
        const split = getRepaymentFundingSplit(r);
        repaidMinor += r.amountMinor;
        repaidFromUnusedMinor += split.unusedBorrowedMinor;
        repaidFromOtherMinor += split.otherFundsMinor;
      }

      const outstandingMinor = Math.max(0, loan.principalAmountMinor - repaidMinor);
      const status = deriveLoanStatus(loan.principalAmountMinor, repaidMinor);

      const loanAllocs = (allocsByLoan.get(loan.id) ?? []).map((alloc) => ({
        ...alloc,
        account: activeAccountsMap.get(alloc.accountId),
      }));
      const allocatedMinor = loanAllocs.reduce((sum, a) => sum + a.amountMinor, 0);
      const availableMinor = Math.max(
        0,
        loan.principalAmountMinor - allocatedMinor - repaidFromUnusedMinor,
      );

      const isOverdue = Boolean(
        loan.dueDate && outstandingMinor > 0 && todayDateStr > loan.dueDate,
      );

      return {
        loan,
        repaidMinor,
        repaidFromUnusedMinor,
        repaidFromOtherMinor,
        outstandingMinor,
        allocatedMinor,
        availableMinor,
        status,
        isOverdue,
        repayments: loanReps,
        allocations: loanAllocs,
      };
    })
    .sort(
      (a, b) =>
        new Date(b.loan.borrowedAt).getTime() - new Date(a.loan.borrowedAt).getTime(),
    );
}

/**
 * Computes realized profit or loss in minor units for a sold or resold CODM account.
 * Returns null if the account is still unsold.
 * Realized profit always equals Selling price - Full account cost (never deducts loan principal again).
 */
export function getAccountProfitMinor(account: CodmAccount): number | null {
  if (account.status !== 'sold' || account.sellingAmountMinor === null) {
    return null;
  }
  return account.sellingAmountMinor - account.purchaseAmountMinor;
}

function isAccountUnsoldAsOf(account: CodmAccount, periodEndMs: number): boolean {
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
  loanContext: LoanCalculationContext,
  matchesPeriod: (timestamp: string) => boolean,
  periodEndMs: number,
): PeriodSummary {
  const activeAccounts = accounts.filter((a) => !a.deletedAt);
  const activeExpenses = expenses.filter((e) => !e.deletedAt);
  const activeIncomes = otherIncomes.filter((i) => !i.deletedAt);
  const activeLoans = (loanContext.loans ?? []).filter((l) => !l.deletedAt);
  const activeLoanMap = new Map(activeLoans.map((l) => [l.id, l]));
  const activeRepayments = (loanContext.repayments ?? []).filter(
    (r) => !r.deletedAt && activeLoanMap.has(r.loanId),
  );
  const activeAllocations = (loanContext.allocations ?? []).filter(
    (a) => !a.deletedAt && activeLoanMap.has(a.loanId),
  );

  // Index borrowed allocation amounts per account
  const borrowedByAccount = new Map<string, number>();
  for (const alloc of activeAllocations) {
    borrowedByAccount.set(
      alloc.accountId,
      (borrowedByAccount.get(alloc.accountId) ?? 0) + alloc.amountMinor,
    );
  }

  let accountInvestmentMinor = 0;
  let personalFundedPurchasesMinor = 0;
  let borrowedFundedPurchasesMinor = 0;
  let purchasedCount = 0;
  let resoldSupplierCostMinor = 0;
  let resoldCount = 0;
  let salesRevenueMinor = 0;
  let soldCount = 0;
  let purchasedCodmProfitMinor = 0;
  let resoldCodmProfitMinor = 0;
  let unsoldPersonalCapitalMinor = 0;
  let unsoldBorrowedCapitalMinor = 0;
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

    const accBorrowedMinor = Math.min(
      acc.purchaseAmountMinor,
      borrowedByAccount.get(acc.id) ?? 0,
    );
    const accPersonalMinor = Math.max(0, acc.purchaseAmountMinor - accBorrowedMinor);

    if (matchesPeriod(acc.purchasedAt)) {
      accountInvestmentMinor += acc.purchaseAmountMinor;
      personalFundedPurchasesMinor += accPersonalMinor;
      borrowedFundedPurchasesMinor += accBorrowedMinor;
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
      unsoldPersonalCapitalMinor += accPersonalMinor;
      unsoldBorrowedCapitalMinor += accBorrowedMinor;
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

  let loansReceivedMinor = 0;
  let loansReceivedCount = 0;
  for (const loan of activeLoans) {
    if (matchesPeriod(loan.borrowedAt)) {
      loansReceivedMinor += loan.principalAmountMinor;
      loansReceivedCount += 1;
    }
  }

  let loanRepaymentsMinor = 0;
  let loanRepaymentsFromUnusedMinor = 0;
  let loanRepaymentsFromOtherMinor = 0;
  let loanRepaymentsCount = 0;
  for (const rep of activeRepayments) {
    if (matchesPeriod(rep.repaidAt)) {
      const split = getRepaymentFundingSplit(rep);
      loanRepaymentsMinor += rep.amountMinor;
      loanRepaymentsFromUnusedMinor += split.unusedBorrowedMinor;
      loanRepaymentsFromOtherMinor += split.otherFundsMinor;
      loanRepaymentsCount += 1;
    }
  }

  // Outstanding debt as of period end (independent of whether loan-funded accounts were sold)
  let outstandingDebtAsOfPeriodEndMinor = 0;
  let outstandingLoansCountAsOfPeriodEnd = 0;
  for (const loan of activeLoans) {
    const borrowedMs = new Date(loan.borrowedAt).getTime();
    if (Number.isNaN(borrowedMs) || borrowedMs > periodEndMs) {
      continue;
    }
    const repaidAsOfEnd = activeRepayments
      .filter((r) => {
        if (r.loanId !== loan.id) return false;
        const repMs = new Date(r.repaidAt).getTime();
        return !Number.isNaN(repMs) && repMs <= periodEndMs;
      })
      .reduce((sum, r) => sum + r.amountMinor, 0);

    const remainingAsOfEnd = Math.max(0, loan.principalAmountMinor - repaidAsOfEnd);
    if (remainingAsOfEnd > 0) {
      outstandingDebtAsOfPeriodEndMinor += remainingAsOfEnd;
      outstandingLoansCountAsOfPeriodEnd += 1;
    }
  }

  // Borrowed money is NOT income; loan repayments are NOT expenses.
  const netEarningsMinor = codmProfitMinor + otherIncomeMinor - expensesMinor;
  const cashFlowMinor =
    salesRevenueMinor +
    otherIncomeMinor +
    loansReceivedMinor -
    accountInvestmentMinor -
    resoldSupplierCostMinor -
    expensesMinor -
    loanRepaymentsMinor;

  return {
    accountInvestmentMinor,
    personalFundedPurchasesMinor,
    borrowedFundedPurchasesMinor,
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
    loansReceivedMinor,
    loansReceivedCount,
    loanRepaymentsMinor,
    loanRepaymentsFromUnusedMinor,
    loanRepaymentsFromOtherMinor,
    loanRepaymentsCount,
    outstandingDebtAsOfPeriodEndMinor,
    outstandingLoansCountAsOfPeriodEnd,
    netEarningsMinor,
    cashFlowMinor,
    unsoldPersonalCapitalMinor,
    unsoldBorrowedCapitalMinor,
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
  loanContext: LoanCalculationContext = {},
): PeriodSummary {
  return summarizePeriod(
    accounts,
    expenses,
    otherIncomes,
    loanContext,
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
  loanContext: LoanCalculationContext = {},
): PeriodSummary {
  return summarizePeriod(
    accounts,
    expenses,
    otherIncomes,
    loanContext,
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
  loanContext: LoanCalculationContext = {},
): Array<PeriodSummary & { month: number }> {
  const result: Array<PeriodSummary & { month: number }> = [];
  for (let m = 1; m <= 12; m += 1) {
    result.push({
      month: m,
      ...calculateMonthlySummary(
        accounts,
        expenses,
        otherIncomes,
        year,
        m,
        loanContext,
      ),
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
  loanContext: LoanCalculationContext = {},
): MonthlyComparison {
  const prev = getPreviousMonth(year, month);
  const currSummary = calculateMonthlySummary(
    accounts,
    expenses,
    otherIncomes,
    year,
    month,
    loanContext,
  );
  const prevSummary = calculateMonthlySummary(
    accounts,
    expenses,
    otherIncomes,
    prev.year,
    prev.month,
    loanContext,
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
 * account resales, loans received, loan repayments, personal expenses, and other income) sorted newest-first.
 */
export function buildUnifiedTransactions(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  loanContext: LoanCalculationContext = {},
): UnifiedTransaction[] {
  const items: UnifiedTransaction[] = [];
  const activeLoans = (loanContext.loans ?? []).filter((l) => !l.deletedAt);
  const activeLoanMap = new Map(activeLoans.map((l) => [l.id, l]));
  const activeAllocations = (loanContext.allocations ?? []).filter(
    (a) => !a.deletedAt && activeLoanMap.has(a.loanId),
  );

  const borrowedByAccount = new Map<string, number>();
  for (const alloc of activeAllocations) {
    borrowedByAccount.set(
      alloc.accountId,
      (borrowedByAccount.get(alloc.accountId) ?? 0) + alloc.amountMinor,
    );
  }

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

    const borrowedMinor = Math.min(
      acc.purchaseAmountMinor,
      borrowedByAccount.get(acc.id) ?? 0,
    );
    const personalMinor = Math.max(0, acc.purchaseAmountMinor - borrowedMinor);

    items.push({
      id: `purchase:${acc.id}`,
      sourceId: acc.id,
      kind: 'account_purchase',
      remark: acc.remark,
      amountMinor: acc.purchaseAmountMinor,
      borrowedMinor: borrowedMinor > 0 ? borrowedMinor : undefined,
      personalMinor: borrowedMinor > 0 ? personalMinor : undefined,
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

  for (const loan of activeLoans) {
    items.push({
      id: `loan:${loan.id}`,
      sourceId: loan.id,
      kind: 'loan_received',
      remark: loan.remark ? `${loan.lenderName} — ${loan.remark}` : loan.lenderName,
      amountMinor: loan.principalAmountMinor,
      signedCashFlowMinor: loan.principalAmountMinor,
      occurredAt: loan.borrowedAt,
      syncStatus: loan.syncStatus,
    });
  }

  for (const rep of loanContext.repayments ?? []) {
    if (rep.deletedAt) continue;
    const parentLoan = activeLoanMap.get(rep.loanId);
    if (!parentLoan) continue;
    const split = getRepaymentFundingSplit(rep);
    items.push({
      id: `repayment:${rep.id}`,
      sourceId: rep.id,
      secondaryId: rep.loanId,
      kind: 'loan_repayment',
      remark: rep.remark
        ? `${parentLoan.lenderName} — ${rep.remark}`
        : `Repaid to ${parentLoan.lenderName}`,
      amountMinor: rep.amountMinor,
      unusedBorrowedRepaidMinor: split.unusedBorrowedMinor,
      otherFundsRepaidMinor: split.otherFundsMinor,
      signedCashFlowMinor: -rep.amountMinor,
      occurredAt: rep.repaidAt,
      syncStatus: rep.syncStatus,
    });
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
