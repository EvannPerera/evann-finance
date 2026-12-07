import { describe, expect, it } from 'vitest';
import {
  buildLoanSummaries,
  buildTradeChainSummary,
  buildUnifiedTransactions,
  calculateCashBalancePosition,
  calculateMonthlyComparison,
  calculateMonthlySummary,
  calculatePreEffectiveCashSummary,
  calculateYearlySummary,
  canTradeAccount,
  computeTradeFinancials,
  getAccountFundingBreakdown,
  getAccountProfitMinor,
  isTradeInAccount,
  isTradedAccount,
} from '../lib/calculations';
import type {
  AccountFundingAllocation,
  AccountTrade,
  CodmAccount,
  Expense,
  Loan,
  LoanRepayment,
  OpeningBalance,
  OtherIncome,
} from '../types/finance';

function makeLocalIso(year: number, month: number, day: number, hour = 12): string {
  return new Date(year, month - 1, day, hour, 0, 0, 0).toISOString();
}

function makeAccount(overrides: Partial<CodmAccount>): CodmAccount {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? 'acc-1',
    tradeType: overrides.tradeType ?? 'purchased',
    fundingSource: overrides.fundingSource ?? 'personal',
    remark: overrides.remark ?? 'Mythic Account',
    purchaseAmountMinor: overrides.purchaseAmountMinor ?? 1000000, // 10,000 LKR
    purchasedAt: overrides.purchasedAt ?? now,
    status: overrides.status ?? 'unsold',
    sellingAmountMinor: overrides.sellingAmountMinor ?? null,
    soldAt: overrides.soldAt ?? null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
    ...overrides,
  };
}

function makeExpense(overrides: Partial<Expense>): Expense {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? 'exp-1',
    remark: overrides.remark ?? 'Fuel',
    amountMinor: overrides.amountMinor ?? 250000,
    occurredAt: overrides.occurredAt ?? now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
    ...overrides,
  };
}

function makeIncome(overrides: Partial<OtherIncome>): OtherIncome {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? 'inc-1',
    remark: overrides.remark ?? 'Freelance',
    amountMinor: overrides.amountMinor ?? 500000,
    occurredAt: overrides.occurredAt ?? now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
    ...overrides,
  };
}

describe('financial calculation engine', () => {
  it('computes individual account profit and loss accurately', () => {
    const profitable = makeAccount({
      status: 'sold',
      purchaseAmountMinor: 1000000,
      sellingAmountMinor: 1450050,
      soldAt: makeLocalIso(2026, 3, 10),
    });
    const lossMaking = makeAccount({
      status: 'sold',
      purchaseAmountMinor: 1000000,
      sellingAmountMinor: 820000,
      soldAt: makeLocalIso(2026, 3, 11),
    });
    const unsold = makeAccount({ status: 'unsold' });

    expect(getAccountProfitMinor(profitable)).toBe(450050);
    expect(getAccountProfitMinor(lossMaking)).toBe(-180000);
    expect(getAccountProfitMinor(unsold)).toBeNull();
  });

  it('handles accounts purchased and sold in different months and never treats unsold inventory as loss', () => {
    const accounts: CodmAccount[] = [
      // Bought Jan, sold Mar
      makeAccount({
        id: 'a1',
        remark: 'Ghost',
        purchaseAmountMinor: 1_000_000, // 10,000 LKR
        purchasedAt: makeLocalIso(2026, 1, 15),
        status: 'sold',
        sellingAmountMinor: 1_500_000, // 15,000 LKR
        soldAt: makeLocalIso(2026, 3, 5),
      }),
      // Bought Feb, still unsold
      makeAccount({
        id: 'a2',
        remark: 'Templar',
        purchaseAmountMinor: 800_000, // 8,000 LKR
        purchasedAt: makeLocalIso(2026, 2, 10),
        status: 'unsold',
      }),
    ];

    const expenses: Expense[] = [
      makeExpense({ id: 'e1', amountMinor: 200_000, occurredAt: makeLocalIso(2026, 3, 2) }),
    ];

    const incomes: OtherIncome[] = [
      makeIncome({ id: 'i1', amountMinor: 300_000, occurredAt: makeLocalIso(2026, 3, 12) }),
    ];

    // Jan: 10,000 invested, 0 sales, 0 realized profit (NOT a loss!), -10,000 cash flow, 10,000 unsold inventory
    const jan = calculateMonthlySummary(accounts, expenses, incomes, 2026, 1);
    expect(jan.accountInvestmentMinor).toBe(1_000_000);
    expect(jan.salesRevenueMinor).toBe(0);
    expect(jan.codmProfitMinor).toBe(0);
    expect(jan.netEarningsMinor).toBe(0);
    expect(jan.cashFlowMinor).toBe(-1_000_000);
    expect(jan.unsoldInventoryValueMinor).toBe(1_000_000);
    expect(jan.unsoldInventoryCount).toBe(1);

    // Feb: 8,000 invested, both a1 and a2 are unsold as of Feb end -> 18,000 unsold inventory!
    const feb = calculateMonthlySummary(accounts, expenses, incomes, 2026, 2);
    expect(feb.accountInvestmentMinor).toBe(800_000);
    expect(feb.codmProfitMinor).toBe(0);
    expect(feb.netEarningsMinor).toBe(0);
    expect(feb.unsoldInventoryValueMinor).toBe(1_800_000);
    expect(feb.unsoldInventoryCount).toBe(2);

    // Mar: a1 sold for 15,000 (cost 10,000 => +5,000 realized profit)
    // Other income: +3,000, Expenses: -2,000
    // Net Earnings = 5,000 + 3,000 - 2,000 = +6,000 (600,000 minor)
    // Cash Flow = 15,000 + 3,000 - 0 - 2,000 = +16,000 (1,600,000 minor)
    // Unsold inventory as of Mar end = only a2 (8,000)
    const mar = calculateMonthlySummary(accounts, expenses, incomes, 2026, 3);
    expect(mar.accountInvestmentMinor).toBe(0);
    expect(mar.salesRevenueMinor).toBe(1_500_000);
    expect(mar.codmProfitMinor).toBe(500_000);
    expect(mar.otherIncomeMinor).toBe(300_000);
    expect(mar.expensesMinor).toBe(200_000);
    expect(mar.netEarningsMinor).toBe(600_000);
    expect(mar.cashFlowMinor).toBe(1_600_000);
    expect(mar.unsoldInventoryValueMinor).toBe(800_000);
    expect(mar.unsoldInventoryCount).toBe(1);
  });

  it('handles year boundaries and previous-month comparisons accurately', () => {
    const accounts: CodmAccount[] = [
      // Bought Dec 2025, sold Jan 2026
      makeAccount({
        id: 'cross-year',
        purchaseAmountMinor: 1_200_000,
        purchasedAt: makeLocalIso(2025, 12, 28, 23),
        status: 'sold',
        sellingAmountMinor: 1_600_000,
        soldAt: makeLocalIso(2026, 1, 2, 1),
      }),
    ];
    const expenses: Expense[] = [
      makeExpense({ id: 'exp-dec', amountMinor: 100_000, occurredAt: makeLocalIso(2025, 12, 20) }),
    ];

    const dec2025 = calculateYearlySummary(accounts, expenses, [], 2025);
    expect(dec2025.accountInvestmentMinor).toBe(1_200_000);
    expect(dec2025.codmProfitMinor).toBe(0);
    expect(dec2025.unsoldInventoryValueMinor).toBe(1_200_000);
    expect(dec2025.netEarningsMinor).toBe(-100_000);

    const jan2026 = calculateYearlySummary(accounts, expenses, [], 2026);
    expect(jan2026.accountInvestmentMinor).toBe(0);
    expect(jan2026.salesRevenueMinor).toBe(1_600_000);
    expect(jan2026.codmProfitMinor).toBe(400_000);
    expect(jan2026.unsoldInventoryValueMinor).toBe(0);

    const comp = calculateMonthlyComparison(accounts, expenses, [], 2026, 1);
    expect(comp.netEarnings.previousMinor).toBe(-100_000);
    expect(comp.netEarnings.currentMinor).toBe(400_000);
    expect(comp.netEarnings.diffMinor).toBe(500_000);
  });

  it('excludes soft-deleted records and never duplicates account sales as other income', () => {
    const accounts = [
      makeAccount({
        id: 'sold-1',
        purchaseAmountMinor: 500_000,
        purchasedAt: makeLocalIso(2026, 5, 1),
        status: 'sold',
        sellingAmountMinor: 700_000,
        soldAt: makeLocalIso(2026, 5, 2),
      }),
      makeAccount({
        id: 'deleted-1',
        purchaseAmountMinor: 999_000,
        purchasedAt: makeLocalIso(2026, 5, 3),
        deletedAt: makeLocalIso(2026, 5, 4),
      }),
    ];
    const incomes = [
      makeIncome({ id: 'inc-1', amountMinor: 100_000, occurredAt: makeLocalIso(2026, 5, 5) }),
    ];

    const may = calculateMonthlySummary(accounts, [], incomes, 2026, 5);
    expect(may.salesRevenueMinor).toBe(700_000);
    expect(may.otherIncomeMinor).toBe(100_000);
    expect(may.accountInvestmentMinor).toBe(500_000);

    const ledger = buildUnifiedTransactions(accounts, [], incomes);
    expect(ledger.map((t) => t.kind).sort()).toEqual([
      'account_purchase',
      'account_sale',
      'income',
    ]);
  });

  it('computes reselling profit, loss, cash flow, and mixed purchased/resold monthly totals accurately', () => {
    const accounts: CodmAccount[] = [
      // Resold at profit: supplier 40,000, sell 55,000 -> +15,000 profit, 0 personal investment
      makeAccount({
        id: 'resell-profit',
        tradeType: 'resold',
        remark: 'Resell Mythic BP',
        purchaseAmountMinor: 4_000_000,
        purchasedAt: makeLocalIso(2026, 6, 5),
        status: 'sold',
        sellingAmountMinor: 5_500_000,
        soldAt: makeLocalIso(2026, 6, 5),
      }),
      // Resold at loss: supplier 20,000, sell 17,500 -> -2,500 loss
      makeAccount({
        id: 'resell-loss',
        tradeType: 'resold',
        remark: 'Resell Quick Loss',
        purchaseAmountMinor: 2_000_000,
        purchasedAt: makeLocalIso(2026, 6, 8),
        status: 'sold',
        sellingAmountMinor: 1_750_000,
        soldAt: makeLocalIso(2026, 6, 8),
      }),
      // Purchased & sold same month: buy 10,000, sell 14,000 -> +4,000 purchased profit
      makeAccount({
        id: 'purchased-sold',
        tradeType: 'purchased',
        remark: 'Bought & Sold Ghost',
        purchaseAmountMinor: 1_000_000,
        purchasedAt: makeLocalIso(2026, 6, 10),
        status: 'sold',
        sellingAmountMinor: 1_400_000,
        soldAt: makeLocalIso(2026, 6, 12),
      }),
      // Purchased & still unsold: buy 8,000 -> 8,000 personal investment + 8,000 unsold capital
      makeAccount({
        id: 'purchased-unsold',
        tradeType: 'purchased',
        remark: 'Held Inventory',
        purchaseAmountMinor: 800_000,
        purchasedAt: makeLocalIso(2026, 6, 15),
        status: 'unsold',
      }),
    ];

    const expenses = [
      makeExpense({ id: 'exp-1', amountMinor: 500_000, occurredAt: makeLocalIso(2026, 6, 20) }),
    ];
    const incomes = [
      makeIncome({ id: 'inc-1', amountMinor: 300_000, occurredAt: makeLocalIso(2026, 6, 22) }),
    ];

    const june = calculateMonthlySummary(accounts, expenses, incomes, 2026, 6);

    // Personal capital invested excludes reselling supplier costs (only 10,000 + 8,000 = 18,000)
    expect(june.accountInvestmentMinor).toBe(1_800_000);
    expect(june.purchasedCount).toBe(2);

    // Reselling supplier costs tracked separately (40,000 + 20,000 = 60,000)
    expect(june.resoldSupplierCostMinor).toBe(6_000_000);
    expect(june.resoldCount).toBe(2);

    // Sales revenue combines purchased sales (14,000) + reselling sales (55,000 + 17,500) = 86,500
    expect(june.salesRevenueMinor).toBe(8_650_000);
    expect(june.soldCount).toBe(3);

    // Profits: purchased = +4,000; resold = +15,000 - 2,500 = +12,500; combined = +16,500
    expect(june.purchasedCodmProfitMinor).toBe(400_000);
    expect(june.resoldCodmProfitMinor).toBe(1_250_000);
    expect(june.codmProfitMinor).toBe(1_650_000);

    // Personal expenses exclude supplier payments (only 5,000)
    expect(june.expensesMinor).toBe(500_000);

    // Net Earnings = 16,500 + 3,000 - 5,000 = +14,500
    expect(june.netEarningsMinor).toBe(1_450_000);

    // Cash Flow = 86,500 + 3,000 - 18,000 - 60,000 - 5,000 = +6,500
    expect(june.cashFlowMinor).toBe(650_000);

    // Unsold inventory excludes reselling (only 8,000)
    expect(june.unsoldInventoryValueMinor).toBe(800_000);
    expect(june.unsoldInventoryCount).toBe(1);

    // Unified ledger emits account_resale without duplicating as account_purchase
    const ledger = buildUnifiedTransactions(accounts, expenses, incomes);
    expect(ledger.filter((t) => t.kind === 'account_resale')).toHaveLength(2);
    expect(ledger.filter((t) => t.kind === 'account_purchase')).toHaveLength(2);
  });

  it('computes loan-funded purchase, sale, partial/full repayments, cash flow, and period-end debt accurately without double-counting', () => {
    const loan: Loan = {
      id: 'loan-1',
      lenderName: 'Kamal',
      principalAmountMinor: 5_000_000, // 50,000 LKR
      remark: 'Working capital',
      borrowedAt: makeLocalIso(2026, 7, 1),
      dueDate: '2026-07-15',
      createdAt: makeLocalIso(2026, 7, 1),
      updatedAt: makeLocalIso(2026, 7, 1),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    // Purchase 80,000 in July: 30,000 personal + 50,000 borrowed from loan-1. Sold 100,000 in Aug. Loan repaid 50,000 in Sep.
    const account = makeAccount({
      id: 'acc-mixed',
      fundingSource: 'mixed',
      remark: 'Mixed Mythic',
      purchaseAmountMinor: 8_000_000, // 80,000 LKR
      purchasedAt: makeLocalIso(2026, 7, 5),
      status: 'sold',
      sellingAmountMinor: 10_000_000, // 100,000 LKR
      soldAt: makeLocalIso(2026, 8, 10),
    });

    const allocation: AccountFundingAllocation = {
      id: 'alloc-1',
      accountId: account.id,
      loanId: loan.id,
      amountMinor: 5_000_000,
      createdAt: makeLocalIso(2026, 7, 5),
      updatedAt: makeLocalIso(2026, 7, 5),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const rep1: LoanRepayment = {
      id: 'rep-1',
      loanId: loan.id,
      amountMinor: 2_000_000, // 20,000 LKR in Aug
      unusedBorrowedMinor: 0,
      otherFundsMinor: 2_000_000,
      remark: 'First installment',
      repaidAt: makeLocalIso(2026, 8, 15),
      createdAt: makeLocalIso(2026, 8, 15),
      updatedAt: makeLocalIso(2026, 8, 15),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const rep2: LoanRepayment = {
      id: 'rep-2',
      loanId: loan.id,
      amountMinor: 3_000_000, // 30,000 LKR in Sep
      unusedBorrowedMinor: 0,
      otherFundsMinor: 3_000_000,
      remark: 'Final settlement',
      repaidAt: makeLocalIso(2026, 9, 5),
      createdAt: makeLocalIso(2026, 9, 5),
      updatedAt: makeLocalIso(2026, 9, 5),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const loanContext = {
      loans: [loan],
      repayments: [rep1, rep2],
      allocations: [allocation],
    };

    // July: +50k loan cash, -80k purchase cash = -30k cash flow; 0 income/expense; 30k personal + 50k borrowed unsold; 50k debt
    const jul = calculateMonthlySummary([account], [], [], 2026, 7, loanContext);
    expect(jul.loansReceivedMinor).toBe(5_000_000);
    expect(jul.personalFundedPurchasesMinor).toBe(3_000_000);
    expect(jul.borrowedFundedPurchasesMinor).toBe(5_000_000);
    expect(jul.accountInvestmentMinor).toBe(8_000_000);
    expect(jul.netEarningsMinor).toBe(0);
    expect(jul.cashFlowMinor).toBe(-3_000_000);
    expect(jul.unsoldPersonalCapitalMinor).toBe(3_000_000);
    expect(jul.unsoldBorrowedCapitalMinor).toBe(5_000_000);
    expect(jul.unsoldInventoryValueMinor).toBe(8_000_000);
    expect(jul.outstandingDebtAsOfPeriodEndMinor).toBe(5_000_000);

    // Aug: Account sold for 100k (profit = +20k; loan NOT subtracted again!), repaid 20k -> 30k debt STILL outstanding despite sale!
    const aug = calculateMonthlySummary([account], [], [], 2026, 8, loanContext);
    expect(aug.codmProfitMinor).toBe(2_000_000);
    expect(aug.netEarningsMinor).toBe(2_000_000); // Repayment is NOT an expense
    expect(aug.loanRepaymentsMinor).toBe(2_000_000);
    expect(aug.cashFlowMinor).toBe(8_000_000); // +100k sale - 20k repayment = +80k
    expect(aug.unsoldInventoryValueMinor).toBe(0);
    expect(aug.unsoldBorrowedCapitalMinor).toBe(0);
    expect(aug.outstandingDebtAsOfPeriodEndMinor).toBe(3_000_000);

    // Full year 2026: net realized profit = +20k, net cash flow = +20k, year-end debt = 0
    const yr = calculateYearlySummary([account], [], [], 2026, loanContext);
    expect(yr.codmProfitMinor).toBe(2_000_000);
    expect(yr.netEarningsMinor).toBe(2_000_000);
    expect(yr.cashFlowMinor).toBe(2_000_000);
    expect(yr.loansReceivedMinor).toBe(5_000_000);
    expect(yr.loanRepaymentsMinor).toBe(5_000_000);
    expect(yr.outstandingDebtAsOfPeriodEndMinor).toBe(0);

    // Loan summaries & historical funding remain preserved after sale and repayment
    const summaries = buildLoanSummaries([loan], [rep1, rep2], [allocation], [account], '2026-07-20');
    expect(summaries[0].status).toBe('paid');
    expect(summaries[0].outstandingMinor).toBe(0);
    expect(summaries[0].isOverdue).toBe(false); // paid loans are never overdue
    expect(summaries[0].allocatedMinor).toBe(5_000_000);
    expect(summaries[0].availableMinor).toBe(0); // repayment/sale never restores funding capacity

    // Overdue detection while active/partially paid
    const activeOverdue = buildLoanSummaries([loan], [rep1], [allocation], [account], '2026-07-20');
    expect(activeOverdue[0].status).toBe('partially_paid');
    expect(activeOverdue[0].outstandingMinor).toBe(3_000_000);
    expect(activeOverdue[0].isOverdue).toBe(true);

    // Account funding breakdown remains visible post-sale and post-repayment
    const breakdown = getAccountFundingBreakdown(account, [allocation], [loan]);
    expect(breakdown.fundingSource).toBe('mixed');
    expect(breakdown.personalMinor).toBe(3_000_000);
    expect(breakdown.borrowedMinor).toBe(5_000_000);

    // Unified ledger includes loan_received and loan_repayment
    const unified = buildUnifiedTransactions([account], [], [], loanContext);
    expect(unified.filter((t) => t.kind === 'loan_received')).toHaveLength(1);
    expect(unified.filter((t) => t.kind === 'loan_repayment')).toHaveLength(2);
  });

  it('distinguishes outstanding debt, historically allocated principal, and available funds when unused loan cash is repaid', () => {
    const loan: Loan = {
      id: 'loan-avail',
      lenderName: 'Nimal',
      principalAmountMinor: 10_000_000, // 100,000 LKR
      remark: '',
      borrowedAt: makeLocalIso(2026, 8, 1),
      dueDate: null,
      createdAt: makeLocalIso(2026, 8, 1),
      updatedAt: makeLocalIso(2026, 8, 1),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const soldAcc = makeAccount({
      id: 'acc-1',
      fundingSource: 'borrowed',
      purchaseAmountMinor: 4_000_000, // 40,000 LKR
      purchasedAt: makeLocalIso(2026, 8, 2),
      status: 'sold',
      sellingAmountMinor: 5_000_000,
      soldAt: makeLocalIso(2026, 8, 3),
    });

    const alloc: AccountFundingAllocation = {
      id: 'alloc-avail',
      accountId: soldAcc.id,
      loanId: loan.id,
      amountMinor: 4_000_000,
      createdAt: makeLocalIso(2026, 8, 2),
      updatedAt: makeLocalIso(2026, 8, 2),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    // Before repayment: 40k allocated (sold does not restore), 100k outstanding, 60k available
    const beforeRepay = buildLoanSummaries([loan], [], [alloc], [soldAcc])[0];
    expect(beforeRepay.allocatedMinor).toBe(4_000_000);
    expect(beforeRepay.outstandingMinor).toBe(10_000_000);
    expect(beforeRepay.availableMinor).toBe(6_000_000);

    // Repay 40k from Other Funds (e.g. account sale proceeds): 60k outstanding, 60k still unspent/available
    const rep40kOther: LoanRepayment = {
      id: 'rep-40k-other',
      loanId: loan.id,
      amountMinor: 4_000_000,
      unusedBorrowedMinor: 0,
      otherFundsMinor: 4_000_000,
      remark: '',
      repaidAt: makeLocalIso(2026, 8, 4),
      createdAt: makeLocalIso(2026, 8, 4),
      updatedAt: makeLocalIso(2026, 8, 4),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const afterRepay40kOther = buildLoanSummaries([loan], [rep40kOther], [alloc], [soldAcc])[0];
    expect(afterRepay40kOther.outstandingMinor).toBe(6_000_000);
    expect(afterRepay40kOther.allocatedMinor).toBe(4_000_000);
    expect(afterRepay40kOther.repaidFromUnusedMinor).toBe(0);
    expect(afterRepay40kOther.repaidFromOtherMinor).toBe(4_000_000);
    expect(afterRepay40kOther.availableMinor).toBe(6_000_000);

    // Repay another 30k from Unused Borrowed funds (70k total repaid, 30k outstanding, 30k unused left)
    const rep30kUnused: LoanRepayment = {
      ...rep40kOther,
      id: 'rep-30k-unused',
      amountMinor: 3_000_000,
      unusedBorrowedMinor: 3_000_000,
      otherFundsMinor: 0,
      repaidAt: makeLocalIso(2026, 8, 5),
    };
    const afterRepay70k = buildLoanSummaries(
      [loan],
      [rep40kOther, rep30kUnused],
      [alloc],
      [soldAcc],
    )[0];
    expect(afterRepay70k.outstandingMinor).toBe(3_000_000);
    expect(afterRepay70k.allocatedMinor).toBe(4_000_000);
    expect(afterRepay70k.repaidFromUnusedMinor).toBe(3_000_000);
    expect(afterRepay70k.availableMinor).toBe(3_000_000);

    // Allocate that remaining 30k to a second purchase:
    // Available borrowing funds MUST become 0 (fixing the old min(principal-allocated, outstanding)=30k bug)
    const acc2 = makeAccount({
      id: 'acc-2',
      fundingSource: 'borrowed',
      purchaseAmountMinor: 3_000_000,
      purchasedAt: makeLocalIso(2026, 8, 6),
    });
    const alloc2: AccountFundingAllocation = {
      ...alloc,
      id: 'alloc-2',
      accountId: acc2.id,
      amountMinor: 3_000_000,
    };
    const afterSecondAlloc = buildLoanSummaries(
      [loan],
      [rep40kOther, rep30kUnused],
      [alloc, alloc2],
      [soldAcc, acc2],
    )[0];
    expect(afterSecondAlloc.outstandingMinor).toBe(3_000_000);
    expect(afterSecondAlloc.allocatedMinor).toBe(7_000_000);
    expect(afterSecondAlloc.repaidFromUnusedMinor).toBe(3_000_000);
    expect(afterSecondAlloc.availableMinor).toBe(0);

    // Split repayment (e.g. 10k unused + 20k other on another loan) & period summary split
    const repSplitFinal: LoanRepayment = {
      ...rep40kOther,
      id: 'rep-final',
      amountMinor: 3_000_000,
      unusedBorrowedMinor: 0,
      otherFundsMinor: 3_000_000,
      repaidAt: makeLocalIso(2026, 8, 7),
    };
    const afterFull = buildLoanSummaries(
      [loan],
      [rep40kOther, rep30kUnused, repSplitFinal],
      [alloc, alloc2],
      [soldAcc, acc2],
    )[0];
    expect(afterFull.outstandingMinor).toBe(0);
    expect(afterFull.allocatedMinor).toBe(7_000_000);
    expect(afterFull.repaidFromUnusedMinor).toBe(3_000_000);
    expect(afterFull.repaidFromOtherMinor).toBe(7_000_000);
    expect(afterFull.availableMinor).toBe(0);

    const augSummary = calculateMonthlySummary([soldAcc, acc2], [], [], 2026, 8, {
      loans: [loan],
      repayments: [rep40kOther, rep30kUnused, repSplitFinal],
      allocations: [alloc, alloc2],
    });
    expect(augSummary.loanRepaymentsMinor).toBe(10_000_000);
    expect(augSummary.loanRepaymentsFromUnusedMinor).toBe(3_000_000);
    expect(augSummary.loanRepaymentsFromOtherMinor).toBe(7_000_000);
  });

  it('implements v1.0.4 trade-in Examples A through F with exact carrying cost, realized profit, Personal-First recovery, and cross-month reports', () => {
    const baseMeta = {
      createdAt: makeLocalIso(2026, 9, 1),
      updatedAt: makeLocalIso(2026, 9, 1),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending' as const,
      lastSyncedAt: null,
      serverVersion: null,
    };

    // Example A: Buy A (100k), trade A -> B + 40k cash, sell B (90k) -> B cost 60k, profit +30k
    const fA = computeTradeFinancials({
      outgoingCarryingCostMinor: 10_000_000,
      outgoingBorrowedMinor: 0,
      cashReceivedMinor: 4_000_000,
      cashPaidMinor: 0,
      extraBorrowedMinor: 0,
    });
    expect(fA.incomingCarryingCostMinor).toBe(6_000_000);
    expect(fA.realizedProfitMinor).toBe(0);
    expect(fA.nextPersonalMinor).toBe(6_000_000);
    expect(fA.nextBorrowedMinor).toBe(0);

    // Example B: Buy A (100k), trade A -> B + 130k cash -> B cost 0, realized +30k; trade B -> C + 25k -> C cost 0, realized +25k
    const fB1 = computeTradeFinancials({
      outgoingCarryingCostMinor: 10_000_000,
      outgoingBorrowedMinor: 0,
      cashReceivedMinor: 13_000_000,
      cashPaidMinor: 0,
      extraBorrowedMinor: 0,
    });
    expect(fB1.incomingCarryingCostMinor).toBe(0);
    expect(fB1.realizedProfitMinor).toBe(3_000_000);
    const fB2 = computeTradeFinancials({
      outgoingCarryingCostMinor: fB1.incomingCarryingCostMinor,
      outgoingBorrowedMinor: fB1.nextBorrowedMinor,
      cashReceivedMinor: 2_500_000,
      cashPaidMinor: 0,
      extraBorrowedMinor: 0,
    });
    expect(fB2.incomingCarryingCostMinor).toBe(0);
    expect(fB2.realizedProfitMinor).toBe(2_500_000);

    // Example C: Buy A (100k), trade A -> B + extra paid 50k -> B cost 150k, sell B (180k) -> +30k profit
    const fC = computeTradeFinancials({
      outgoingCarryingCostMinor: 10_000_000,
      outgoingBorrowedMinor: 0,
      cashReceivedMinor: 0,
      cashPaidMinor: 5_000_000,
      extraBorrowedMinor: 0,
    });
    expect(fC.incomingCarryingCostMinor).toBe(15_000_000);
    expect(fC.realizedProfitMinor).toBe(0);

    // Example E: 100k fully borrowed L1 -> B + 40k cash => B carries 60k borrowed, 0 personal
    const fE = computeTradeFinancials({
      outgoingCarryingCostMinor: 10_000_000,
      outgoingBorrowedMinor: 10_000_000,
      cashReceivedMinor: 4_000_000,
      cashPaidMinor: 0,
      extraBorrowedMinor: 0,
    });
    expect(fE.incomingCarryingCostMinor).toBe(6_000_000);
    expect(fE.nextBorrowedMinor).toBe(6_000_000);
    expect(fE.nextFundingSource).toBe('borrowed');

    // Example F: 100k mixed (40k personal + 60k L1) -> B + 20k extra L2 borrowed => B cost 120k (40k personal + 80k borrowed)
    // Next: trade B -> C + 50k cash received => Personal-First recovers 40k personal first, then 10k borrowed -> C cost 70k (100% borrowed)
    const fF1 = computeTradeFinancials({
      outgoingCarryingCostMinor: 10_000_000,
      outgoingBorrowedMinor: 6_000_000,
      cashReceivedMinor: 0,
      cashPaidMinor: 2_000_000,
      extraBorrowedMinor: 2_000_000,
    });
    expect(fF1.incomingCarryingCostMinor).toBe(12_000_000);
    expect(fF1.nextPersonalMinor).toBe(4_000_000);
    expect(fF1.nextBorrowedMinor).toBe(8_000_000);
    expect(fF1.nextFundingSource).toBe('mixed');

    const fF2 = computeTradeFinancials({
      outgoingCarryingCostMinor: fF1.incomingCarryingCostMinor,
      outgoingBorrowedMinor: fF1.nextBorrowedMinor,
      cashReceivedMinor: 5_000_000,
      cashPaidMinor: 0,
      extraBorrowedMinor: 0,
    });
    expect(fF2.incomingCarryingCostMinor).toBe(7_000_000);
    expect(fF2.nextPersonalMinor).toBe(0);
    expect(fF2.nextBorrowedMinor).toBe(7_000_000);
    expect(fF2.nextFundingSource).toBe('borrowed');
    expect(fF2.realizedProfitMinor).toBe(0);

    // Build full Example D 3-hop chain across Sep/Oct + final sale in Oct:
    // Buy A (100k, Sep 2) -> Swap A->B (0, Sep 10) -> B->C (+20k, Oct 1) -> C->D (-30k extra paid, Oct 5) -> Sell D (140k, Oct 20)
    const chainId = 'chain-d';
    const accA: CodmAccount = makeAccount({
      id: 'acc-a',
      remark: 'Account A',
      purchaseAmountMinor: 10_000_000,
      purchasedAt: makeLocalIso(2026, 9, 2),
      status: 'traded',
      tradedAt: makeLocalIso(2026, 9, 10),
      tradeChainId: chainId,
    });
    const accB: CodmAccount = makeAccount({
      id: 'acc-b',
      tradeType: 'trade_in',
      remark: 'Account B',
      purchaseAmountMinor: 10_000_000,
      purchasedAt: makeLocalIso(2026, 9, 10),
      status: 'traded',
      tradedAt: makeLocalIso(2026, 10, 1),
      tradeChainId: chainId,
      sourceTradeId: 'tr-1',
    });
    const accC: CodmAccount = makeAccount({
      id: 'acc-c',
      tradeType: 'trade_in',
      remark: 'Account C',
      purchaseAmountMinor: 8_000_000,
      purchasedAt: makeLocalIso(2026, 10, 1),
      status: 'traded',
      tradedAt: makeLocalIso(2026, 10, 5),
      tradeChainId: chainId,
      sourceTradeId: 'tr-2',
    });
    const accD: CodmAccount = makeAccount({
      id: 'acc-d',
      tradeType: 'trade_in',
      remark: 'Account D',
      purchaseAmountMinor: 11_000_000,
      purchasedAt: makeLocalIso(2026, 10, 5),
      status: 'sold',
      sellingAmountMinor: 14_000_000,
      soldAt: makeLocalIso(2026, 10, 20),
      tradeChainId: chainId,
      sourceTradeId: 'tr-3',
    });

    expect(isTradedAccount(accA)).toBe(true);
    expect(isTradeInAccount(accB)).toBe(true);
    expect(canTradeAccount(accD)).toBe(false);
    expect(canTradeAccount(makeAccount({ id: 'unsold', status: 'unsold' }))).toBe(true);

    const trades: AccountTrade[] = [
      {
        ...baseMeta,
        id: 'tr-1',
        chainId,
        operationId: 'op-1',
        outgoingAccountId: 'acc-a',
        incomingAccountId: 'acc-b',
        tradeMode: 'direct_exchange',
        outgoingCarryingCostMinor: 10_000_000,
        cashReceivedMinor: 0,
        cashPaidMinor: 0,
        incomingCarryingCostMinor: 10_000_000,
        realizedProfitMinor: 0,
        extraFundingSource: 'personal',
        estimatedIncomingValueMinor: null,
        notes: 'Swap',
        tradedAt: makeLocalIso(2026, 9, 10),
      },
      {
        ...baseMeta,
        id: 'tr-2',
        chainId,
        operationId: 'op-2',
        outgoingAccountId: 'acc-b',
        incomingAccountId: 'acc-c',
        tradeMode: 'receive_cash',
        outgoingCarryingCostMinor: 10_000_000,
        cashReceivedMinor: 2_000_000,
        cashPaidMinor: 0,
        incomingCarryingCostMinor: 8_000_000,
        realizedProfitMinor: 0,
        extraFundingSource: 'personal',
        estimatedIncomingValueMinor: null,
        notes: '+20k',
        tradedAt: makeLocalIso(2026, 10, 1),
      },
      {
        ...baseMeta,
        id: 'tr-3',
        chainId,
        operationId: 'op-3',
        outgoingAccountId: 'acc-c',
        incomingAccountId: 'acc-d',
        tradeMode: 'pay_cash',
        outgoingCarryingCostMinor: 8_000_000,
        cashReceivedMinor: 0,
        cashPaidMinor: 3_000_000,
        incomingCarryingCostMinor: 11_000_000,
        realizedProfitMinor: 0,
        extraFundingSource: 'personal',
        estimatedIncomingValueMinor: null,
        notes: '-30k',
        tradedAt: makeLocalIso(2026, 10, 5),
      },
    ];

    const chainSummary = buildTradeChainSummary(
      chainId,
      [accA, accB, accC, accD],
      trades,
      [],
      [],
    );
    expect(chainSummary).not.toBeNull();
    expect(chainSummary?.steps).toHaveLength(3);
    expect(chainSummary?.totalCashInvestedMinor).toBe(13_000_000);
    expect(chainSummary?.finalSaleProfitMinor).toBe(3_000_000);
    expect(chainSummary?.cumulativeRealizedProfitMinor).toBe(3_000_000);

    // Cross-month inventory & cashflow check:
    // End of Sep: Acc A is traded, Acc B is unsold with 100k carrying cost
    const sep = calculateMonthlySummary([accA, accB, accC, accD], [], [], 2026, 9, { trades });
    expect(sep.unsoldInventoryCount).toBe(1);
    expect(sep.unsoldInventoryValueMinor).toBe(10_000_000);
    expect(sep.cashFlowMinor).toBe(-10_000_000);

    // End of Oct: Acc D sold for 140k (+30k vs 110k carrying cost), extra cash paid 30k, cash received 20k -> Oct cashflow = +140k + 20k - 30k = +130k
    const oct = calculateMonthlySummary([accA, accB, accC, accD], [], [], 2026, 10, { trades });
    expect(oct.unsoldInventoryCount).toBe(0);
    expect(oct.tradeCount).toBe(2);
    expect(oct.tradeCashReceivedMinor).toBe(2_000_000);
    expect(oct.tradeCashPaidMinor).toBe(3_000_000);
    expect(oct.tradeInSaleProfitMinor).toBe(3_000_000);
    expect(oct.codmProfitMinor).toBe(3_000_000);
    expect(oct.cashFlowMinor).toBe(13_000_000);

    // Yearly check: -100k - 30k + 20k + 140k = +30k profit and +30k cash flow (zero double counting)
    const yr = calculateYearlySummary([accA, accB, accC, accD], [], [], 2026, { trades });
    expect(yr.codmProfitMinor).toBe(3_000_000);
    expect(yr.cashFlowMinor).toBe(3_000_000);

    // Unified transactions emits 1 purchase (Acc A), 3 trades, and 1 sale (Acc D) — NO fake duplicate purchases for B, C, D!
    const txs = buildUnifiedTransactions([accA, accB, accC, accD], [], [], { trades });
    expect(txs.filter((t) => t.kind === 'account_purchase')).toHaveLength(1);
    expect(txs.filter((t) => t.kind === 'account_trade')).toHaveLength(3);
    expect(txs.filter((t) => t.kind === 'account_sale')).toHaveLength(1);
  });

  it('completely reverses trade cash, profit, loan exposure, and cross-month reports when an erroneous trade is undone', () => {
    const nowIso = makeLocalIso(2026, 11, 1);
    const loan: Loan = {
      id: 'rev-loan',
      lenderName: 'Reversal Lender',
      principalAmountMinor: 5_000_000,
      remark: '',
      borrowedAt: makeLocalIso(2026, 9, 1),
      dueDate: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const accA: CodmAccount = makeAccount({
      id: 'rev-a',
      remark: 'Erroneously Traded Account',
      purchaseAmountMinor: 10_000_000,
      purchasedAt: makeLocalIso(2026, 9, 5),
      status: 'traded',
      tradedAt: makeLocalIso(2026, 10, 10),
      tradeChainId: 'rev-chain',
    });
    const accB: CodmAccount = makeAccount({
      id: 'rev-b',
      tradeType: 'trade_in',
      fundingSource: 'mixed',
      remark: 'Reversed Incoming',
      purchaseAmountMinor: 12_000_000,
      purchasedAt: makeLocalIso(2026, 10, 10),
      status: 'unsold',
      tradeChainId: 'rev-chain',
      sourceTradeId: 'rev-t1',
      carryingBorrowedMinor: 2_000_000,
    });
    const trade: AccountTrade = {
      id: 'rev-t1',
      chainId: 'rev-chain',
      operationId: 'rev-op1',
      outgoingAccountId: 'rev-a',
      incomingAccountId: 'rev-b',
      tradeMode: 'pay_cash',
      outgoingCarryingCostMinor: 10_000_000,
      cashReceivedMinor: 0,
      cashPaidMinor: 2_000_000,
      incomingCarryingCostMinor: 12_000_000,
      realizedProfitMinor: 0,
      extraFundingSource: 'borrowed',
      estimatedIncomingValueMinor: null,
      notes: '',
      tradedAt: makeLocalIso(2026, 10, 10),
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const extraAlloc: AccountFundingAllocation = {
      id: 'rev-alloc',
      accountId: 'rev-b',
      loanId: 'rev-loan',
      tradeId: 'rev-t1',
      amountMinor: 2_000_000,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    // Before Undo (in October): 1 trade, 2M extra paid via loan, 12M carrying cost in unsold inventory
    const octBefore = calculateMonthlySummary([accA, accB], [], [], 2026, 10, {
      loans: [loan],
      repayments: [],
      allocations: [extraAlloc],
      trades: [trade],
    });
    expect(octBefore.tradeCount).toBe(1);
    expect(octBefore.tradeCashPaidMinor).toBe(2_000_000);
    expect(octBefore.unsoldInventoryValueMinor).toBe(12_000_000);
    expect(octBefore.unsoldBorrowedCapitalMinor).toBe(2_000_000);

    // After Undo in November: soft-deleted trade + incoming + extra alloc, accA restored to unsold
    const undoneAt = makeLocalIso(2026, 11, 2);
    const accARestored: CodmAccount = { ...accA, status: 'unsold', tradedAt: null, tradeChainId: null };
    const accBDeleted: CodmAccount = { ...accB, deletedAt: undoneAt };
    const tradeDeleted: AccountTrade = { ...trade, deletedAt: undoneAt };
    const allocDeleted: AccountFundingAllocation = { ...extraAlloc, deletedAt: undoneAt };

    const octAfter = calculateMonthlySummary([accARestored, accBDeleted], [], [], 2026, 10, {
      loans: [loan],
      repayments: [],
      allocations: [allocDeleted],
      trades: [tradeDeleted],
    });
    expect(octAfter.tradeCount).toBe(0);
    expect(octAfter.tradeCashPaidMinor).toBe(0);
    expect(octAfter.unsoldInventoryCount).toBe(1);
    expect(octAfter.unsoldInventoryValueMinor).toBe(10_000_000);
    expect(octAfter.unsoldBorrowedCapitalMinor).toBe(0);
    expect(octAfter.unsoldPersonalCapitalMinor).toBe(10_000_000);

    const loanSummary = buildLoanSummaries([loan], [], [allocDeleted], [accARestored, accBDeleted])[0];
    expect(loanSummary.allocatedMinor).toBe(0);
    expect(loanSummary.availableMinor).toBe(5_000_000);
  });

  it('verifies all v1.0.5 Examples A-H (immediate deduction, loans, resale, trade-in, negative cash, financial position)', () => {
    const ob = (minor: number, day = 1): OpeningBalance => ({
      id: 'ob-1',
      amountMinor: minor,
      effectiveAt: makeLocalIso(2026, 12, day),
      remark: 'Opening cash',
      operationId: 'op-1',
      convertedFromType: null,
      convertedFromId: null,
      createdAt: makeLocalIso(2026, 12, day),
      updatedAt: makeLocalIso(2026, 12, day),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    });

    // Example A: Opening 60,000 - Purchase 40,000 => Available Cash 20,000
    const accA = makeAccount({
      id: 'acc-a',
      purchaseAmountMinor: 4_000_000,
      purchasedAt: makeLocalIso(2026, 12, 2),
      status: 'unsold',
    });
    const posA = calculateCashBalancePosition([accA], [], [], {
      openingBalances: [ob(6_000_000)],
    });
    expect(posA.availableCashMinor).toBe(2_000_000);
    expect(posA.unsoldInventoryValueMinor).toBe(4_000_000);
    expect(posA.netFinancialPositionMinor).toBe(6_000_000);

    // Example B: 20,000 - Fuel Expense 5,000 => 15,000
    const fuel: Expense = {
      id: 'exp-1',
      remark: 'Fuel',
      amountMinor: 500_000,
      occurredAt: makeLocalIso(2026, 12, 3),
      createdAt: makeLocalIso(2026, 12, 3),
      updatedAt: makeLocalIso(2026, 12, 3),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const posB = calculateCashBalancePosition([accA], [fuel], [], {
      openingBalances: [ob(6_000_000)],
    });
    expect(posB.availableCashMinor).toBe(1_500_000);
    expect(posB.netFinancialPositionMinor).toBe(5_500_000);

    // Example C: Sell accA for 55,000 => Cash 70,000, Profit 15,000 (not double-counted)
    const accASold = makeAccount({
      ...accA,
      status: 'sold',
      sellingAmountMinor: 5_500_000,
      soldAt: makeLocalIso(2026, 12, 4),
    });
    const posC = calculateCashBalancePosition([accASold], [fuel], [], {
      openingBalances: [ob(6_000_000)],
    });
    expect(posC.availableCashMinor).toBe(7_000_000);
    expect(posC.unsoldInventoryValueMinor).toBe(0);
    expect(posC.netFinancialPositionMinor).toBe(7_000_000);
    const sumC = calculateMonthlySummary([accASold], [fuel], [], 2026, 12, {
      openingBalances: [ob(6_000_000)],
    });
    expect(sumC.codmProfitMinor).toBe(1_500_000);
    expect(sumC.openingCashBalanceMinor).toBe(6_000_000);
    expect(sumC.closingCashBalanceMinor).toBe(7_000_000);

    // Example D & E: Opening 60,000 + Loan 50,000 - Purchase 80,000 => Cash 30,000, Debt 50,000;
    // then Loan Repay 10,000 => Cash 20,000, Debt 40,000, Net Position stays 60,000
    const loan: Loan = {
      id: 'loan-1',
      lenderName: 'Kamal',
      principalAmountMinor: 5_000_000,
      remark: '',
      borrowedAt: makeLocalIso(2026, 12, 2),
      dueDate: null,
      createdAt: makeLocalIso(2026, 12, 2),
      updatedAt: makeLocalIso(2026, 12, 2),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const bigAcc = makeAccount({
      id: 'acc-big',
      fundingSource: 'mixed',
      purchaseAmountMinor: 8_000_000,
      purchasedAt: makeLocalIso(2026, 12, 3),
    });
    const posD = calculateCashBalancePosition([bigAcc], [], [], {
      openingBalances: [ob(6_000_000)],
      loans: [loan],
    });
    expect(posD.availableCashMinor).toBe(3_000_000);
    expect(posD.outstandingLoanDebtMinor).toBe(5_000_000);
    expect(posD.netFinancialPositionMinor).toBe(6_000_000);

    const repay: LoanRepayment = {
      id: 'rep-1',
      loanId: loan.id,
      amountMinor: 1_000_000,
      unusedBorrowedMinor: 0,
      otherFundsMinor: 1_000_000,
      remark: '',
      repaidAt: makeLocalIso(2026, 12, 5),
      createdAt: makeLocalIso(2026, 12, 5),
      updatedAt: makeLocalIso(2026, 12, 5),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const posE = calculateCashBalancePosition([bigAcc], [], [], {
      openingBalances: [ob(6_000_000)],
      loans: [loan],
      repayments: [repay],
    });
    expect(posE.availableCashMinor).toBe(2_000_000);
    expect(posE.outstandingLoanDebtMinor).toBe(4_000_000);
    expect(posE.netFinancialPositionMinor).toBe(6_000_000);

    // Example F: Supplier Reselling (Opening 60,000 + Buyer 50,000 - Supplier 40,000 => 70,000)
    const resold = makeAccount({
      id: 'acc-resold',
      tradeType: 'resold',
      purchaseAmountMinor: 4_000_000,
      purchasedAt: makeLocalIso(2026, 12, 6),
      status: 'sold',
      sellingAmountMinor: 5_000_000,
      soldAt: makeLocalIso(2026, 12, 6),
    });
    const posF = calculateCashBalancePosition([resold], [], [], {
      openingBalances: [ob(6_000_000)],
    });
    expect(posF.availableCashMinor).toBe(7_000_000);

    // Example G: Account Trade-In (Opening 60,000 - A 40,000 + Trade B +10,000 cash => 30,000;
    // Sell B 45,000 => Final Cash 75,000, Total Profit 15,000)
    const tradedOut = makeAccount({
      id: 'acc-t-out',
      purchaseAmountMinor: 4_000_000,
      purchasedAt: makeLocalIso(2026, 12, 2),
      status: 'traded',
      tradedAt: makeLocalIso(2026, 12, 4),
      tradeChainId: 'chain-g',
    });
    const tradeInB = makeAccount({
      id: 'acc-t-in',
      tradeType: 'trade_in',
      purchaseAmountMinor: 3_000_000,
      purchasedAt: makeLocalIso(2026, 12, 4),
      status: 'unsold',
      tradeChainId: 'chain-g',
      sourceTradeId: 'tr-g',
    });
    const tradeG: AccountTrade = {
      id: 'tr-g',
      chainId: 'chain-g',
      operationId: 'op-g',
      outgoingAccountId: tradedOut.id,
      incomingAccountId: tradeInB.id,
      tradeMode: 'receive_cash',
      outgoingCarryingCostMinor: 4_000_000,
      cashReceivedMinor: 1_000_000,
      cashPaidMinor: 0,
      incomingCarryingCostMinor: 3_000_000,
      realizedProfitMinor: 0,
      extraFundingSource: 'personal',
      estimatedIncomingValueMinor: null,
      notes: '',
      tradedAt: makeLocalIso(2026, 12, 4),
      createdAt: makeLocalIso(2026, 12, 4),
      updatedAt: makeLocalIso(2026, 12, 4),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const posGBeforeSale = calculateCashBalancePosition([tradedOut, tradeInB], [], [], {
      openingBalances: [ob(6_000_000)],
      trades: [tradeG],
    });
    expect(posGBeforeSale.availableCashMinor).toBe(3_000_000);
    expect(posGBeforeSale.unsoldInventoryValueMinor).toBe(3_000_000);

    const soldB: CodmAccount = {
      ...tradeInB,
      status: 'sold',
      sellingAmountMinor: 4_500_000,
      soldAt: makeLocalIso(2026, 12, 8),
    };
    const asOfDec10Ms = new Date(2026, 11, 10, 12, 0, 0, 0).getTime();
    const posGAfterSale = calculateCashBalancePosition(
      [tradedOut, soldB],
      [],
      [],
      {
        openingBalances: [ob(6_000_000)],
        trades: [tradeG],
      },
      asOfDec10Ms,
    );
    expect(posGAfterSale.availableCashMinor).toBe(7_500_000);
    const sumG = calculateMonthlySummary([tradedOut, soldB], [], [], 2026, 12, {
      openingBalances: [ob(6_000_000)],
      trades: [tradeG],
    });
    expect(sumG.codmProfitMinor).toBe(1_500_000);

    // Example H: Negative Balance (Opening 10,000 - Purchase 15,000 => -5,000, unclamped)
    const accH = makeAccount({
      id: 'acc-h',
      purchaseAmountMinor: 1_500_000,
      purchasedAt: makeLocalIso(2026, 12, 3),
    });
    const posH = calculateCashBalancePosition([accH], [], [], {
      openingBalances: [ob(1_000_000)],
    });
    expect(posH.availableCashMinor).toBe(-500_000);
  });

  it('computes dynamic monthly/yearly carry forward, empty months, backdated edits, and prevents double-counting converted records', () => {
    // Example I: Nov closing 60,000 -> Dec Purchase 40,000 + Expense 5,000 => Dec closing 15,000 -> Jan opening 15,000
    const novOb: OpeningBalance = {
      id: 'ob-nov',
      amountMinor: 6_000_000,
      effectiveAt: makeLocalIso(2026, 11, 20),
      remark: 'Converted from Nov income',
      operationId: 'op-nov',
      convertedFromType: 'income',
      convertedFromId: 'inc-nov',
      createdAt: makeLocalIso(2026, 11, 20),
      updatedAt: makeLocalIso(2026, 11, 20),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    // Even if original inc-nov somehow remained non-deleted defensively, engine MUST NOT double-count it
    const staleDupIncome: OtherIncome = {
      id: 'inc-nov',
      remark: 'Prev cash',
      amountMinor: 6_000_000,
      occurredAt: makeLocalIso(2026, 11, 20),
      createdAt: makeLocalIso(2026, 11, 20),
      updatedAt: makeLocalIso(2026, 11, 20),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const decPurchase = makeAccount({
      id: 'dec-acc',
      purchaseAmountMinor: 4_000_000,
      purchasedAt: makeLocalIso(2026, 12, 5),
    });
    const decExpense: Expense = {
      id: 'dec-exp',
      remark: 'Food',
      amountMinor: 500_000,
      occurredAt: makeLocalIso(2026, 12, 6),
      createdAt: makeLocalIso(2026, 12, 6),
      updatedAt: makeLocalIso(2026, 12, 6),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const ctx = { openingBalances: [novOb] };
    const nov = calculateMonthlySummary([decPurchase], [decExpense], [staleDupIncome], 2026, 11, ctx);
    expect(nov.otherIncomeMinor).toBe(0);
    expect(nov.netEarningsMinor).toBe(0);
    expect(nov.openingCashBalanceMinor).toBe(6_000_000);
    expect(nov.closingCashBalanceMinor).toBe(6_000_000);

    const dec = calculateMonthlySummary([decPurchase], [decExpense], [staleDupIncome], 2026, 12, ctx);
    expect(dec.openingCashBalanceMinor).toBe(6_000_000);
    expect(dec.totalCashSpentMinor).toBe(4_500_000);
    expect(dec.cashFlowMinor).toBe(-4_500_000);
    expect(dec.closingCashBalanceMinor).toBe(1_500_000);

    // Year rollover to Jan 2027, Feb 2027 (empty month), and Annual 2027
    const jan2027 = calculateMonthlySummary([decPurchase], [decExpense], [staleDupIncome], 2027, 1, ctx);
    const feb2027 = calculateMonthlySummary([decPurchase], [decExpense], [staleDupIncome], 2027, 2, ctx);
    const annual2027 = calculateYearlySummary([decPurchase], [decExpense], [staleDupIncome], 2027, ctx);
    expect(jan2027.openingCashBalanceMinor).toBe(1_500_000);
    expect(jan2027.closingCashBalanceMinor).toBe(1_500_000);
    expect(feb2027.openingCashBalanceMinor).toBe(1_500_000);
    expect(annual2027.openingCashBalanceMinor).toBe(1_500_000);

    // Backdated Nov expense immediately recalculates Dec & Jan carry-forward + negative carry-forward check
    const backdatedNovExp: Expense = {
      ...decExpense,
      id: 'nov-big-exp',
      amountMinor: 7_000_000,
      occurredAt: makeLocalIso(2026, 11, 25),
    };
    const decAfterBackdate = calculateMonthlySummary(
      [decPurchase],
      [decExpense, backdatedNovExp],
      [],
      2026,
      12,
      ctx,
    );
    const janAfterBackdate = calculateMonthlySummary(
      [decPurchase],
      [decExpense, backdatedNovExp],
      [],
      2027,
      1,
      ctx,
    );
    expect(decAfterBackdate.openingCashBalanceMinor).toBe(-1_000_000);
    expect(decAfterBackdate.closingCashBalanceMinor).toBe(-5_500_000);
    expect(janAfterBackdate.openingCashBalanceMinor).toBe(-5_500_000);

    const txLedger = buildUnifiedTransactions([decPurchase], [decExpense], [staleDupIncome], ctx);
    expect(txLedger.some((t) => t.kind === 'opening_balance')).toBe(true);
    expect(txLedger.some((t) => t.id === 'income:inc-nov')).toBe(false);
  });

  it('excludes future-dated entries from Available Cash Right Now until effective date and detects prior entries before opening balance date', () => {
    const asOfDec7Ms = new Date(2026, 11, 7, 12, 0, 0, 0).getTime();
    const currentExp: Expense = {
      id: 'exp-now',
      remark: 'Today coffee',
      amountMinor: 100_000,
      occurredAt: makeLocalIso(2026, 12, 5),
      createdAt: makeLocalIso(2026, 12, 5),
      updatedAt: makeLocalIso(2026, 12, 5),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const futureIncome: OtherIncome = {
      id: 'inc-future',
      remark: 'Next week payout',
      amountMinor: 5_000_000,
      occurredAt: makeLocalIso(2026, 12, 20),
      createdAt: makeLocalIso(2026, 12, 7),
      updatedAt: makeLocalIso(2026, 12, 7),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };
    const ob: OpeningBalance = {
      id: 'ob-dec',
      amountMinor: 2_000_000,
      effectiveAt: makeLocalIso(2026, 12, 6),
      remark: 'Dec 6 baseline',
      operationId: 'op-dec',
      convertedFromType: null,
      convertedFromId: null,
      conversionReversedAt: null,
      createdAt: makeLocalIso(2026, 12, 6),
      updatedAt: makeLocalIso(2026, 12, 6),
      deletedAt: null,
      version: 1,
      syncStatus: 'pending',
      lastSyncedAt: null,
      serverVersion: null,
    };

    const posBeforeFuture = calculateCashBalancePosition(
      [],
      [currentExp],
      [futureIncome],
      { openingBalances: [ob] },
      asOfDec7Ms,
    );
    // Available cash on Dec 7 ignores future Dec 20 income (2,000,000 - 100,000 = 1,900,000)
    expect(posBeforeFuture.availableCashMinor).toBe(1_900_000);
    expect(posBeforeFuture.futureScheduledCount).toBe(1);
    expect(posBeforeFuture.futureScheduledNetMinor).toBe(5_000_000);

    // Once Dec 21 arrives, Dec 20 income is automatically included
    const asOfDec21Ms = new Date(2026, 11, 21, 12, 0, 0, 0).getTime();
    const posAfterFuture = calculateCashBalancePosition(
      [],
      [currentExp],
      [futureIncome],
      { openingBalances: [ob] },
      asOfDec21Ms,
    );
    expect(posAfterFuture.availableCashMinor).toBe(6_900_000);
    expect(posAfterFuture.futureScheduledCount).toBe(0);

    // Pre-effective summary warns if transactions exist before Dec 6 opening date
    const preCheck = calculatePreEffectiveCashSummary(
      [],
      [currentExp],
      [futureIncome],
      { openingBalances: [ob] },
      ob.effectiveAt,
    );
    expect(preCheck.priorRecordCount).toBe(1);
    expect(preCheck.priorNetCashMinor).toBe(-100_000);
  });
});
