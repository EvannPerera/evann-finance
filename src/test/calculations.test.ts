import { describe, expect, it } from 'vitest';
import {
  buildLoanSummaries,
  buildUnifiedTransactions,
  calculateMonthlyComparison,
  calculateMonthlySummary,
  calculateYearlySummary,
  getAccountFundingBreakdown,
  getAccountProfitMinor,
} from '../lib/calculations';
import type {
  AccountFundingAllocation,
  CodmAccount,
  Expense,
  Loan,
  LoanRepayment,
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
});
