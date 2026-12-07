import type {
  AccountFundingAllocation,
  AccountTrade,
  CashBalancePosition,
  CodmAccount,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
  LoanStatus,
  LoanSummary,
  MetricDelta,
  MonthlyComparison,
  OpeningBalance,
  OtherIncome,
  PeriodSummary,
  UnifiedTransaction,
} from '../types/finance';
import {
  getLocalMonthEndMs,
  getLocalMonthStartMs,
  getLocalYearEndMs,
  getLocalYearStartMs,
  getPreviousMonth,
} from './dates';

export interface LoanCalculationContext {
  loans?: Loan[];
  repayments?: LoanRepayment[];
  allocations?: AccountFundingAllocation[];
  trades?: AccountTrade[];
  openingBalances?: OpeningBalance[];
}

export function isResoldAccount(account: Pick<CodmAccount, 'tradeType'>): boolean {
  return (account.tradeType ?? 'purchased') === 'resold';
}

export function isTradeInAccount(account: Pick<CodmAccount, 'tradeType'>): boolean {
  return account.tradeType === 'trade_in';
}

export function isTradedAccount(account: Pick<CodmAccount, 'status'>): boolean {
  return account.status === 'traded';
}

export function canTradeAccount(account: CodmAccount): boolean {
  return !account.deletedAt && !isResoldAccount(account) && account.status === 'unsold';
}

/**
 * Deterministic Personal-First Cost Recovery attribution for account trade-ins.
 *
 * When cash R is received on a trade (outgoing carrying cost C = C_borrowed + C_personal,
 * additional cash paid P = P_borrowed + P_personal):
 * - New carrying cost = max(0, C + P - R)
 * - Immediate realized profit = max(0, R - C - P)
 * - Unrecovered personal capital = max(0, (C_personal + P_personal) - R)
 * - Unrecovered borrowed capital = max(0, incomingCarryingCost - nextPersonal)
 *
 * Historical loan allocations on the outgoing account remain untouched and are NEVER
 * duplicated onto the incoming account or restored by trading.
 */
export function computeTradeFinancials(input: {
  outgoingCarryingCostMinor: number;
  outgoingBorrowedMinor: number;
  cashReceivedMinor: number;
  cashPaidMinor: number;
  extraBorrowedMinor: number;
}): {
  incomingCarryingCostMinor: number;
  realizedProfitMinor: number;
  nextBorrowedMinor: number;
  nextPersonalMinor: number;
  nextFundingSource: FundingSource;
} {
  const C = Math.max(0, input.outgoingCarryingCostMinor);
  const C_borrowed = Math.max(0, Math.min(C, input.outgoingBorrowedMinor));
  const C_personal = C - C_borrowed;
  const R = Math.max(0, input.cashReceivedMinor);
  const P = Math.max(0, input.cashPaidMinor);
  const P_borrowed = Math.max(0, Math.min(P, input.extraBorrowedMinor));
  const P_personal = P - P_borrowed;

  const incomingCarryingCostMinor = Math.max(0, C + P - R);
  const realizedProfitMinor = Math.max(0, R - C - P);

  const personalPool = C_personal + P_personal;
  const personalRecovered = Math.min(R, personalPool);
  const nextPersonalMinor = personalPool - personalRecovered;
  const nextBorrowedMinor = Math.max(0, incomingCarryingCostMinor - nextPersonalMinor);

  const nextFundingSource: FundingSource =
    nextBorrowedMinor === 0
      ? 'personal'
      : nextBorrowedMinor >= incomingCarryingCostMinor && incomingCarryingCostMinor > 0
        ? 'borrowed'
        : 'mixed';

  return {
    incomingCarryingCostMinor,
    realizedProfitMinor,
    nextBorrowedMinor,
    nextPersonalMinor,
    nextFundingSource,
  };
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
  if (isTradeInAccount(account)) {
    const borrowedMinor = Math.min(
      account.purchaseAmountMinor,
      Math.max(0, account.carryingBorrowedMinor ?? 0),
    );
    const personalMinor = Math.max(0, account.purchaseAmountMinor - borrowedMinor);
    const derivedSource: FundingSource =
      borrowedMinor === 0
        ? 'personal'
        : borrowedMinor >= account.purchaseAmountMinor && account.purchaseAmountMinor > 0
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

  if (account.status === 'traded') {
    if (!account.tradedAt) {
      return false;
    }
    const tradedMs = new Date(account.tradedAt).getTime();
    if (Number.isNaN(tradedMs)) {
      return false;
    }
    return tradedMs > periodEndMs;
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

function parseTimestampMs(timestamp: string | null | undefined): number | null {
  if (!timestamp) return null;
  const ms = new Date(timestamp).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function resolveConvertedSourceExclusions(openingBalances: OpeningBalance[]): {
  excludedIncomeIds: Set<string>;
  excludedExpenseIds: Set<string>;
} {
  const excludedIncomeIds = new Set<string>();
  const excludedExpenseIds = new Set<string>();
  for (const ob of openingBalances) {
    if (ob.deletedAt || !ob.convertedFromId) continue;
    if (ob.convertedFromType === 'income') {
      excludedIncomeIds.add(ob.convertedFromId);
    } else if (ob.convertedFromType === 'expense') {
      excludedExpenseIds.add(ob.convertedFromId);
    }
  }
  return { excludedIncomeIds, excludedExpenseIds };
}

function summarizePeriod(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  loanContext: LoanCalculationContext,
  periodStartMs: number,
  periodEndMs: number,
): PeriodSummary {
  const activeAccounts = accounts.filter((a) => !a.deletedAt);
  const activeOpeningBalances = (loanContext.openingBalances ?? []).filter((o) => !o.deletedAt);
  const { excludedIncomeIds, excludedExpenseIds } =
    resolveConvertedSourceExclusions(activeOpeningBalances);
  const activeExpenses = expenses.filter((e) => !e.deletedAt && !excludedExpenseIds.has(e.id));
  const activeIncomes = otherIncomes.filter((i) => !i.deletedAt && !excludedIncomeIds.has(i.id));
  const activeLoans = (loanContext.loans ?? []).filter((l) => !l.deletedAt);
  const activeLoanMap = new Map(activeLoans.map((l) => [l.id, l]));
  const activeRepayments = (loanContext.repayments ?? []).filter(
    (r) => !r.deletedAt && activeLoanMap.has(r.loanId),
  );
  const activeAllocations = (loanContext.allocations ?? []).filter(
    (a) => !a.deletedAt && activeLoanMap.has(a.loanId),
  );
  const activeTrades = (loanContext.trades ?? []).filter((t) => !t.deletedAt);

  const isInPeriod = (ts: string | null | undefined): boolean => {
    const ms = parseTimestampMs(ts);
    return ms !== null && ms >= periodStartMs && ms <= periodEndMs;
  };
  const isBeforePeriod = (ts: string | null | undefined): boolean => {
    const ms = parseTimestampMs(ts);
    return ms !== null && ms < periodStartMs;
  };

  let priorCarryForwardMinor = 0;
  let openingBalanceEntryInPeriodMinor = 0;

  for (const ob of activeOpeningBalances) {
    if (isBeforePeriod(ob.effectiveAt)) {
      priorCarryForwardMinor += ob.amountMinor;
    } else if (isInPeriod(ob.effectiveAt)) {
      openingBalanceEntryInPeriodMinor += ob.amountMinor;
    }
  }

  // Index borrowed allocation amounts per account and per trade (new extra borrowed cash only)
  const borrowedByAccount = new Map<string, number>();
  const borrowedByTrade = new Map<string, number>();
  for (const alloc of activeAllocations) {
    borrowedByAccount.set(
      alloc.accountId,
      (borrowedByAccount.get(alloc.accountId) ?? 0) + alloc.amountMinor,
    );
    if (alloc.tradeId) {
      borrowedByTrade.set(
        alloc.tradeId,
        (borrowedByTrade.get(alloc.tradeId) ?? 0) + alloc.amountMinor,
      );
    }
  }

  let accountInvestmentMinor = 0;
  let personalFundedPurchasesMinor = 0;
  let borrowedFundedPurchasesMinor = 0;
  let purchasedCount = 0;
  let resoldSupplierCostMinor = 0;
  let resoldCount = 0;
  let tradeCount = 0;
  let tradeCashReceivedMinor = 0;
  let tradeCashPaidMinor = 0;
  let tradePersonalPaidMinor = 0;
  let tradeBorrowedPaidMinor = 0;
  let tradeRealizedProfitMinor = 0;
  let tradeInSaleProfitMinor = 0;
  let tradeInUnsoldCount = 0;
  let tradeInUnsoldCarryingCostMinor = 0;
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
      if (acc.sellingAmountMinor !== null) {
        if (isInPeriod(eventAt)) {
          salesRevenueMinor += acc.sellingAmountMinor;
          resoldSupplierCostMinor += acc.purchaseAmountMinor;
          resoldCodmProfitMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
          resoldCount += 1;
          soldCount += 1;
        } else if (isBeforePeriod(eventAt)) {
          priorCarryForwardMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
        }
      }
      continue;
    }

    if (isTradeInAccount(acc)) {
      const accBorrowedExposure = Math.min(
        acc.purchaseAmountMinor,
        Math.max(0, acc.carryingBorrowedMinor ?? 0),
      );
      const accPersonalExposure = Math.max(0, acc.purchaseAmountMinor - accBorrowedExposure);

      if (acc.status === 'sold' && acc.soldAt !== null && acc.sellingAmountMinor !== null) {
        if (isInPeriod(acc.soldAt)) {
          salesRevenueMinor += acc.sellingAmountMinor;
          tradeInSaleProfitMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
          soldCount += 1;
        } else if (isBeforePeriod(acc.soldAt)) {
          priorCarryForwardMinor += acc.sellingAmountMinor;
        }
      }

      if (isAccountUnsoldAsOf(acc, periodEndMs)) {
        tradeInUnsoldCount += 1;
        tradeInUnsoldCarryingCostMinor += acc.purchaseAmountMinor;
        unsoldInventoryValueMinor += acc.purchaseAmountMinor;
        unsoldPersonalCapitalMinor += accPersonalExposure;
        unsoldBorrowedCapitalMinor += accBorrowedExposure;
        unsoldInventoryCount += 1;
      }
      continue;
    }

    const accBorrowedMinor = Math.min(
      acc.purchaseAmountMinor,
      borrowedByAccount.get(acc.id) ?? 0,
    );
    const accPersonalMinor = Math.max(0, acc.purchaseAmountMinor - accBorrowedMinor);

    if (isInPeriod(acc.purchasedAt)) {
      accountInvestmentMinor += acc.purchaseAmountMinor;
      personalFundedPurchasesMinor += accPersonalMinor;
      borrowedFundedPurchasesMinor += accBorrowedMinor;
      purchasedCount += 1;
    } else if (isBeforePeriod(acc.purchasedAt)) {
      priorCarryForwardMinor -= acc.purchaseAmountMinor;
    }

    if (acc.status === 'sold' && acc.soldAt !== null && acc.sellingAmountMinor !== null) {
      if (isInPeriod(acc.soldAt)) {
        salesRevenueMinor += acc.sellingAmountMinor;
        purchasedCodmProfitMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
        soldCount += 1;
      } else if (isBeforePeriod(acc.soldAt)) {
        priorCarryForwardMinor += acc.sellingAmountMinor;
      }
    }

    if (isAccountUnsoldAsOf(acc, periodEndMs)) {
      unsoldInventoryValueMinor += acc.purchaseAmountMinor;
      unsoldPersonalCapitalMinor += accPersonalMinor;
      unsoldBorrowedCapitalMinor += accBorrowedMinor;
      unsoldInventoryCount += 1;
    }
  }

  for (const trade of activeTrades) {
    if (isBeforePeriod(trade.tradedAt)) {
      priorCarryForwardMinor += trade.cashReceivedMinor - trade.cashPaidMinor;
      continue;
    }
    if (!isInPeriod(trade.tradedAt)) continue;
    tradeCount += 1;
    tradeCashReceivedMinor += trade.cashReceivedMinor;
    tradeCashPaidMinor += trade.cashPaidMinor;
    const tradeBorrowedMinor = Math.min(
      trade.cashPaidMinor,
      borrowedByTrade.get(trade.id) ?? borrowedByAccount.get(trade.incomingAccountId) ?? 0,
    );
    tradeBorrowedPaidMinor += tradeBorrowedMinor;
    tradePersonalPaidMinor += Math.max(0, trade.cashPaidMinor - tradeBorrowedMinor);
    tradeRealizedProfitMinor += trade.realizedProfitMinor;
  }

  const codmProfitMinor =
    purchasedCodmProfitMinor +
    resoldCodmProfitMinor +
    tradeRealizedProfitMinor +
    tradeInSaleProfitMinor;

  let otherIncomeMinor = 0;
  let otherIncomeCount = 0;
  for (const inc of activeIncomes) {
    if (isInPeriod(inc.occurredAt)) {
      otherIncomeMinor += inc.amountMinor;
      otherIncomeCount += 1;
    } else if (isBeforePeriod(inc.occurredAt)) {
      priorCarryForwardMinor += inc.amountMinor;
    }
  }

  let expensesMinor = 0;
  let expensesCount = 0;
  for (const exp of activeExpenses) {
    if (isInPeriod(exp.occurredAt)) {
      expensesMinor += exp.amountMinor;
      expensesCount += 1;
    } else if (isBeforePeriod(exp.occurredAt)) {
      priorCarryForwardMinor -= exp.amountMinor;
    }
  }

  let loansReceivedMinor = 0;
  let loansReceivedCount = 0;
  for (const loan of activeLoans) {
    if (isInPeriod(loan.borrowedAt)) {
      loansReceivedMinor += loan.principalAmountMinor;
      loansReceivedCount += 1;
    } else if (isBeforePeriod(loan.borrowedAt)) {
      priorCarryForwardMinor += loan.principalAmountMinor;
    }
  }

  let loanRepaymentsMinor = 0;
  let loanRepaymentsFromUnusedMinor = 0;
  let loanRepaymentsFromOtherMinor = 0;
  let loanRepaymentsCount = 0;
  for (const rep of activeRepayments) {
    if (isInPeriod(rep.repaidAt)) {
      const split = getRepaymentFundingSplit(rep);
      loanRepaymentsMinor += rep.amountMinor;
      loanRepaymentsFromUnusedMinor += split.unusedBorrowedMinor;
      loanRepaymentsFromOtherMinor += split.otherFundsMinor;
      loanRepaymentsCount += 1;
    } else if (isBeforePeriod(rep.repaidAt)) {
      priorCarryForwardMinor -= rep.amountMinor;
    }
  }

  // Outstanding debt as of period end (independent of whether loan-funded accounts were sold)
  let outstandingDebtAsOfPeriodEndMinor = 0;
  let outstandingLoansCountAsOfPeriodEnd = 0;
  for (const loan of activeLoans) {
    const borrowedMs = parseTimestampMs(loan.borrowedAt);
    if (borrowedMs === null || borrowedMs > periodEndMs) {
      continue;
    }
    const repaidAsOfEnd = activeRepayments
      .filter((r) => {
        if (r.loanId !== loan.id) return false;
        const repMs = parseTimestampMs(r.repaidAt);
        return repMs !== null && repMs <= periodEndMs;
      })
      .reduce((sum, r) => sum + r.amountMinor, 0);

    const remainingAsOfEnd = Math.max(0, loan.principalAmountMinor - repaidAsOfEnd);
    if (remainingAsOfEnd > 0) {
      outstandingDebtAsOfPeriodEndMinor += remainingAsOfEnd;
      outstandingLoansCountAsOfPeriodEnd += 1;
    }
  }

  // Borrowed money and opening balances are NOT income; loan repayments are NOT expenses.
  const netEarningsMinor = codmProfitMinor + otherIncomeMinor - expensesMinor;
  const totalCashReceivedMinor =
    salesRevenueMinor + otherIncomeMinor + loansReceivedMinor + tradeCashReceivedMinor;
  const totalCashSpentMinor =
    accountInvestmentMinor +
    expensesMinor +
    resoldSupplierCostMinor +
    tradeCashPaidMinor +
    loanRepaymentsMinor;
  const cashFlowMinor = totalCashReceivedMinor - totalCashSpentMinor;
  const openingCashBalanceMinor = priorCarryForwardMinor + openingBalanceEntryInPeriodMinor;
  const closingCashBalanceMinor = openingCashBalanceMinor + cashFlowMinor;

  return {
    accountInvestmentMinor,
    personalFundedPurchasesMinor,
    borrowedFundedPurchasesMinor,
    purchasedCount,
    resoldSupplierCostMinor,
    resoldCount,
    tradeCount,
    tradeCashReceivedMinor,
    tradeCashPaidMinor,
    tradePersonalPaidMinor,
    tradeBorrowedPaidMinor,
    tradeRealizedProfitMinor,
    tradeInSaleProfitMinor,
    tradeInUnsoldCount,
    tradeInUnsoldCarryingCostMinor,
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
    priorCarryForwardMinor,
    openingBalanceEntryInPeriodMinor,
    openingCashBalanceMinor,
    totalCashReceivedMinor,
    totalCashSpentMinor,
    closingCashBalanceMinor,
    unsoldPersonalCapitalMinor,
    unsoldBorrowedCapitalMinor,
    unsoldInventoryValueMinor,
    unsoldInventoryCount,
  };
}

/**
 * Calculates accurate financial summary for a specific local calendar month (1-12),
 * including dynamic cash balance carry-forward from all prior months and years.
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
    getLocalMonthStartMs(year, month),
    getLocalMonthEndMs(year, month),
  );
}

/**
 * Calculates accurate financial summary for an entire local calendar year,
 * including dynamic cash balance carry-forward from prior years.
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
    getLocalYearStartMs(year),
    getLocalYearEndMs(year),
  );
}

/**
 * Computes net cash flow of recorded non-opening transactions strictly before a given timestamp.
 * Optionally excludes a specific income/expense record (e.g., when previewing its conversion).
 */
export function calculatePreEffectiveCashSummary(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  loanContext: LoanCalculationContext,
  effectiveAtIso: string,
  excludeSource?: { sourceType: 'income' | 'expense'; id: string } | null,
): { priorNetCashMinor: number; priorRecordCount: number } {
  const cutoffMs = parseTimestampMs(effectiveAtIso);
  if (cutoffMs === null) {
    return { priorNetCashMinor: 0, priorRecordCount: 0 };
  }

  const activeOpeningBalances = (loanContext.openingBalances ?? []).filter((o) => !o.deletedAt);
  const { excludedIncomeIds, excludedExpenseIds } =
    resolveConvertedSourceExclusions(activeOpeningBalances);
  if (excludeSource?.sourceType === 'income') excludedIncomeIds.add(excludeSource.id);
  if (excludeSource?.sourceType === 'expense') excludedExpenseIds.add(excludeSource.id);

  let priorNetCashMinor = 0;
  let priorRecordCount = 0;

  for (const acc of accounts) {
    if (acc.deletedAt) continue;
    if (isResoldAccount(acc)) {
      const ms = parseTimestampMs(acc.soldAt ?? acc.purchasedAt);
      if (ms !== null && ms < cutoffMs && acc.sellingAmountMinor !== null) {
        priorNetCashMinor += acc.sellingAmountMinor - acc.purchaseAmountMinor;
        priorRecordCount += 1;
      }
      continue;
    }
    if (!isTradeInAccount(acc)) {
      const purMs = parseTimestampMs(acc.purchasedAt);
      if (purMs !== null && purMs < cutoffMs) {
        priorNetCashMinor -= acc.purchaseAmountMinor;
        priorRecordCount += 1;
      }
    }
    if (acc.status === 'sold' && acc.sellingAmountMinor !== null) {
      const soldMs = parseTimestampMs(acc.soldAt);
      if (soldMs !== null && soldMs < cutoffMs) {
        priorNetCashMinor += acc.sellingAmountMinor;
        priorRecordCount += 1;
      }
    }
  }

  for (const tr of loanContext.trades ?? []) {
    if (tr.deletedAt) continue;
    const trMs = parseTimestampMs(tr.tradedAt);
    if (trMs !== null && trMs < cutoffMs) {
      priorNetCashMinor += tr.cashReceivedMinor - tr.cashPaidMinor;
      priorRecordCount += 1;
    }
  }

  for (const inc of otherIncomes) {
    if (inc.deletedAt || excludedIncomeIds.has(inc.id)) continue;
    const ms = parseTimestampMs(inc.occurredAt);
    if (ms !== null && ms < cutoffMs) {
      priorNetCashMinor += inc.amountMinor;
      priorRecordCount += 1;
    }
  }

  for (const exp of expenses) {
    if (exp.deletedAt || excludedExpenseIds.has(exp.id)) continue;
    const ms = parseTimestampMs(exp.occurredAt);
    if (ms !== null && ms < cutoffMs) {
      priorNetCashMinor -= exp.amountMinor;
      priorRecordCount += 1;
    }
  }

  for (const loan of loanContext.loans ?? []) {
    if (loan.deletedAt) continue;
    const ms = parseTimestampMs(loan.borrowedAt);
    if (ms !== null && ms < cutoffMs) {
      priorNetCashMinor += loan.principalAmountMinor;
      priorRecordCount += 1;
    }
  }

  for (const rep of loanContext.repayments ?? []) {
    if (rep.deletedAt) continue;
    const ms = parseTimestampMs(rep.repaidAt);
    if (ms !== null && ms < cutoffMs) {
      priorNetCashMinor -= rep.amountMinor;
      priorRecordCount += 1;
    }
  }

  return { priorNetCashMinor, priorRecordCount };
}

/**
 * Computes current all-time Available Cash Balance and Net Financial Position
 * directly from authoritative active financial records effective on or before `asOfMs`.
 * Future-dated transactions (`timestamp > asOfMs`) are excluded until their effective date arrives.
 */
export function calculateCashBalancePosition(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  loanContext: LoanCalculationContext = {},
  asOfMs: number = Date.now(),
): CashBalancePosition {
  const effectiveUpToNow = summarizePeriod(
    accounts,
    expenses,
    otherIncomes,
    loanContext,
    Number.NEGATIVE_INFINITY,
    asOfMs,
  );
  const futureWindow = summarizePeriod(
    accounts,
    expenses,
    otherIncomes,
    loanContext,
    asOfMs + 1,
    Number.POSITIVE_INFINITY,
  );

  const activeOpeningBalance =
    (loanContext.openingBalances ?? [])
      .filter((o) => !o.deletedAt)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0] ?? null;

  const availableCashMinor = effectiveUpToNow.closingCashBalanceMinor;
  const unsoldInventoryValueMinor = effectiveUpToNow.unsoldInventoryValueMinor;
  const outstandingLoanDebtMinor = effectiveUpToNow.outstandingDebtAsOfPeriodEndMinor;

  const futureOb =
    activeOpeningBalance &&
    (parseTimestampMs(activeOpeningBalance.effectiveAt) ?? 0) > asOfMs
      ? activeOpeningBalance.amountMinor
      : 0;
  const futureScheduledNetMinor = futureWindow.cashFlowMinor + futureOb;
  const futureScheduledCount =
    futureWindow.purchasedCount +
    futureWindow.soldCount +
    futureWindow.tradeCount +
    futureWindow.otherIncomeCount +
    futureWindow.expensesCount +
    futureWindow.loansReceivedCount +
    futureWindow.loanRepaymentsCount +
    (futureOb !== 0 ? 1 : 0);

  return {
    availableCashMinor,
    unsoldInventoryValueMinor,
    unsoldInventoryCount: effectiveUpToNow.unsoldInventoryCount,
    outstandingLoanDebtMinor,
    outstandingLoansCount: effectiveUpToNow.outstandingLoansCountAsOfPeriodEnd,
    netFinancialPositionMinor:
      availableCashMinor + unsoldInventoryValueMinor - outstandingLoanDebtMinor,
    activeOpeningBalance,
    futureScheduledCount,
    futureScheduledNetMinor,
  };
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
    closingCashBalance: buildDelta(
      currSummary.closingCashBalanceMinor,
      prevSummary.closingCashBalanceMinor,
    ),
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
 * Builds a unified chronological ledger of all financial events (opening balances, account purchases,
 * account sales, account resales, account trades, loans received, loan repayments, personal expenses,
 * and other income) sorted newest-first.
 */
export function buildUnifiedTransactions(
  accounts: CodmAccount[],
  expenses: Expense[],
  otherIncomes: OtherIncome[],
  loanContext: LoanCalculationContext = {},
): UnifiedTransaction[] {
  const items: UnifiedTransaction[] = [];
  const activeOpeningBalances = (loanContext.openingBalances ?? []).filter((o) => !o.deletedAt);
  const { excludedIncomeIds, excludedExpenseIds } =
    resolveConvertedSourceExclusions(activeOpeningBalances);
  const activeLoans = (loanContext.loans ?? []).filter((l) => !l.deletedAt);
  const activeLoanMap = new Map(activeLoans.map((l) => [l.id, l]));
  const activeAllocations = (loanContext.allocations ?? []).filter(
    (a) => !a.deletedAt && activeLoanMap.has(a.loanId),
  );

  for (const ob of activeOpeningBalances) {
    items.push({
      id: `opening_balance:${ob.id}`,
      sourceId: ob.id,
      secondaryId: ob.convertedFromId ?? undefined,
      kind: 'opening_balance',
      remark: ob.remark ? ob.remark : 'Opening Balance',
      amountMinor: Math.abs(ob.amountMinor),
      convertedFromType: ob.convertedFromType,
      signedCashFlowMinor: ob.amountMinor,
      occurredAt: ob.effectiveAt,
      syncStatus: ob.syncStatus,
    });
  }

  const borrowedByAccount = new Map<string, number>();
  for (const alloc of activeAllocations) {
    borrowedByAccount.set(
      alloc.accountId,
      (borrowedByAccount.get(alloc.accountId) ?? 0) + alloc.amountMinor,
    );
  }

  const accountMap = new Map<string, CodmAccount>();
  for (const acc of accounts) {
    if (!acc.deletedAt) {
      accountMap.set(acc.id, acc);
    }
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

    if (!isTradeInAccount(acc)) {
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
        tradeChainId: acc.tradeChainId ?? undefined,
        signedCashFlowMinor: -acc.purchaseAmountMinor,
        occurredAt: acc.purchasedAt,
        syncStatus: acc.syncStatus,
      });
    }

    if (acc.status === 'sold' && acc.soldAt !== null && acc.sellingAmountMinor !== null) {
      items.push({
        id: `sale:${acc.id}`,
        sourceId: acc.id,
        kind: 'account_sale',
        remark: acc.remark,
        amountMinor: acc.sellingAmountMinor,
        tradeChainId: acc.tradeChainId ?? undefined,
        signedCashFlowMinor: acc.sellingAmountMinor,
        profitMinor: acc.sellingAmountMinor - acc.purchaseAmountMinor,
        occurredAt: acc.soldAt,
        syncStatus: acc.syncStatus,
      });
    }
  }

  for (const trade of loanContext.trades ?? []) {
    if (trade.deletedAt) continue;
    const outAcc = accountMap.get(trade.outgoingAccountId);
    const inAcc = accountMap.get(trade.incomingAccountId);
    const signedCash = trade.cashReceivedMinor - trade.cashPaidMinor;
    items.push({
      id: `trade:${trade.id}`,
      sourceId: trade.id,
      secondaryId: trade.chainId,
      kind: 'account_trade',
      remark: `${outAcc?.remark ?? 'Account'} → ${inAcc?.remark ?? 'Trade-In'}`,
      amountMinor:
        trade.tradeMode === 'receive_cash'
          ? trade.cashReceivedMinor
          : trade.tradeMode === 'pay_cash'
            ? trade.cashPaidMinor
            : trade.incomingCarryingCostMinor,
      cashReceivedMinor: trade.cashReceivedMinor,
      cashPaidMinor: trade.cashPaidMinor,
      carryingCostAfterMinor: trade.incomingCarryingCostMinor,
      tradeChainId: trade.chainId,
      signedCashFlowMinor: signedCash,
      profitMinor: trade.realizedProfitMinor > 0 ? trade.realizedProfitMinor : undefined,
      occurredAt: trade.tradedAt,
      syncStatus: trade.syncStatus,
    });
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
    if (exp.deletedAt || excludedExpenseIds.has(exp.id)) continue;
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
    if (inc.deletedAt || excludedIncomeIds.has(inc.id)) continue;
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

export interface TradeChainStep {
  trade: AccountTrade;
  outgoingAccount?: CodmAccount;
  incomingAccount?: CodmAccount;
  extraAllocations: Array<{ allocation: AccountFundingAllocation; loan?: Loan }>;
}

export interface TradeChainSummary {
  chainId: string;
  originAccount?: CodmAccount;
  currentAccount?: CodmAccount;
  steps: TradeChainStep[];
  linkedLoanAllocations: Array<{
    allocation: AccountFundingAllocation;
    loan?: Loan;
    account?: CodmAccount;
    isOriginAllocation: boolean;
  }>;
  linkedLoans: Array<{
    accountId: string;
    loanId: string;
    tradeId: string | null;
    lenderName: string;
    allocatedMinor: number;
  }>;
  originalPurchaseMinor: number;
  totalCashPaidInTradesMinor: number;
  totalCashReceivedInTradesMinor: number;
  finalSaleMinor: number;
  finalSaleProfitMinor: number;
  currentCarryingCostMinor: number;
  totalTradeRealizedProfitMinor: number;
  totalCashInvestedMinor: number;
  totalCashRecoveredMinor: number;
  currentUnrecoveredInvestmentMinor: number;
  cumulativeRealizedProfitMinor: number;
}

export function buildTradeChainSummary(
  chainId: string,
  accounts: CodmAccount[],
  trades: AccountTrade[],
  allocations: AccountFundingAllocation[],
  loans: Loan[],
): TradeChainSummary | null {
  const activeAccounts = accounts.filter((a) => !a.deletedAt);
  const accById = new Map(activeAccounts.map((a) => [a.id, a]));
  const loanById = new Map(loans.filter((l) => !l.deletedAt).map((l) => [l.id, l]));
  const activeAllocs = allocations.filter((a) => !a.deletedAt && loanById.has(a.loanId));

  const chainTrades = trades
    .filter((t) => !t.deletedAt && t.chainId === chainId)
    .sort((a, b) => {
      const diff = new Date(a.tradedAt).getTime() - new Date(b.tradedAt).getTime();
      return diff !== 0 ? diff : a.createdAt.localeCompare(b.createdAt);
    });

  if (chainTrades.length === 0) {
    return null;
  }

  // Order steps topologically by outgoing -> incoming when timestamps match
  const orderedSteps: AccountTrade[] = [];
  const stepByOutgoing = new Map(chainTrades.map((t) => [t.outgoingAccountId, t]));
  const incomingSet = new Set(chainTrades.map((t) => t.incomingAccountId));
  let cur = chainTrades.find((t) => !incomingSet.has(t.outgoingAccountId)) ?? chainTrades[0];
  const visitedIds = new Set<string>();
  while (cur && !visitedIds.has(cur.id)) {
    visitedIds.add(cur.id);
    orderedSteps.push(cur);
    cur = stepByOutgoing.get(cur.incomingAccountId) as AccountTrade;
  }
  for (const t of chainTrades) {
    if (!visitedIds.has(t.id)) {
      orderedSteps.push(t);
    }
  }

  const originAccount = accById.get(orderedSteps[0].outgoingAccountId);
  const currentAccount = accById.get(orderedSteps[orderedSteps.length - 1].incomingAccountId);

  const chainAccountIds = new Set<string>();
  for (const step of orderedSteps) {
    chainAccountIds.add(step.outgoingAccountId);
    chainAccountIds.add(step.incomingAccountId);
  }

  const steps: TradeChainStep[] = orderedSteps.map((trade) => {
    const stepAllocs = activeAllocs
      .filter((al) => al.tradeId === trade.id || (!al.tradeId && al.accountId === trade.incomingAccountId))
      .map((allocation) => ({ allocation, loan: loanById.get(allocation.loanId) }));
    return {
      trade,
      outgoingAccount: accById.get(trade.outgoingAccountId),
      incomingAccount: accById.get(trade.incomingAccountId),
      extraAllocations: stepAllocs,
    };
  });

  const linkedLoanAllocations = activeAllocs
    .filter((al) => chainAccountIds.has(al.accountId))
    .map((allocation) => ({
      allocation,
      loan: loanById.get(allocation.loanId),
      account: accById.get(allocation.accountId),
      isOriginAllocation: originAccount ? allocation.accountId === originAccount.id : false,
    }));

  const originPurchase = originAccount?.purchaseAmountMinor ?? orderedSteps[0].outgoingCarryingCostMinor;
  const totalCashPaidInTrades = orderedSteps.reduce((s, t) => s + t.cashPaidMinor, 0);
  const totalCashReceivedInTrades = orderedSteps.reduce((s, t) => s + t.cashReceivedMinor, 0);
  const immediateTradeProfits = orderedSteps.reduce((s, t) => s + t.realizedProfitMinor, 0);

  const finalSaleProceeds =
    currentAccount?.status === 'sold' && currentAccount.sellingAmountMinor !== null
      ? currentAccount.sellingAmountMinor
      : 0;
  const finalSaleProfit =
    currentAccount?.status === 'sold' && currentAccount.sellingAmountMinor !== null
      ? currentAccount.sellingAmountMinor - currentAccount.purchaseAmountMinor
      : 0;

  const currentCarryingCostMinor =
    currentAccount && currentAccount.status === 'unsold'
      ? currentAccount.purchaseAmountMinor
      : 0;

  return {
    chainId,
    originAccount,
    currentAccount,
    steps,
    linkedLoanAllocations,
    linkedLoans: linkedLoanAllocations.map((item) => ({
      accountId: item.allocation.accountId,
      loanId: item.allocation.loanId,
      tradeId: item.allocation.tradeId ?? null,
      lenderName: item.loan?.lenderName ?? 'Loan',
      allocatedMinor: item.allocation.amountMinor,
    })),
    originalPurchaseMinor: originPurchase,
    totalCashPaidInTradesMinor: totalCashPaidInTrades,
    totalCashReceivedInTradesMinor: totalCashReceivedInTrades,
    finalSaleMinor: finalSaleProceeds,
    finalSaleProfitMinor: finalSaleProfit,
    currentCarryingCostMinor,
    totalTradeRealizedProfitMinor: immediateTradeProfits,
    totalCashInvestedMinor: originPurchase + totalCashPaidInTrades,
    totalCashRecoveredMinor: totalCashReceivedInTrades + finalSaleProceeds,
    currentUnrecoveredInvestmentMinor: currentCarryingCostMinor,
    cumulativeRealizedProfitMinor: immediateTradeProfits + finalSaleProfit,
  };
}
