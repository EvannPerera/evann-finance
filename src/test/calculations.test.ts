import { describe, expect, it } from 'vitest';
import {
  buildUnifiedTransactions,
  calculateMonthlyComparison,
  calculateMonthlySummary,
  calculateYearlySummary,
  getAccountProfitMinor,
} from '../lib/calculations';
import type { CodmAccount, Expense, OtherIncome } from '../types/finance';

function makeLocalIso(year: number, month: number, day: number, hour = 12): string {
  return new Date(year, month - 1, day, hour, 0, 0, 0).toISOString();
}

function makeAccount(overrides: Partial<CodmAccount>): CodmAccount {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? 'acc-1',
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
});
