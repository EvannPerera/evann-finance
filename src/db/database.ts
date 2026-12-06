import Dexie, { type Table } from 'dexie';
import type {
  AccountFundingAllocation,
  AppSetting,
  CodmAccount,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
  OtherIncome,
  SyncConflict,
} from '../types/finance';

export class EvannFinanceDB extends Dexie {
  accounts!: Table<CodmAccount, string>;
  expenses!: Table<Expense, string>;
  otherIncomes!: Table<OtherIncome, string>;
  loans!: Table<Loan, string>;
  loanRepayments!: Table<LoanRepayment, string>;
  accountFundingAllocations!: Table<AccountFundingAllocation, string>;
  syncConflicts!: Table<SyncConflict, string>;
  settings!: Table<AppSetting, string>;

  constructor(dbName = 'EvannFinanceDB_local') {
    super(dbName);
    this.version(1).stores({
      accounts: 'id, status, purchasedAt, soldAt, updatedAt, deletedAt, syncStatus',
      expenses: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
      otherIncomes: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
      syncConflicts: 'id, entityType, entityId, detectedAt',
      settings: 'key',
    });

    this.version(2)
      .stores({
        accounts:
          'id, tradeType, status, purchasedAt, soldAt, updatedAt, deletedAt, syncStatus',
        expenses: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
        otherIncomes: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
        syncConflicts: 'id, entityType, entityId, detectedAt',
        settings: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('accounts')
          .toCollection()
          .modify((acc: Record<string, unknown>) => {
            if (acc.tradeType !== 'purchased' && acc.tradeType !== 'resold') {
              acc.tradeType = 'purchased';
            }
          });
      });

    this.version(3)
      .stores({
        accounts:
          'id, tradeType, fundingSource, status, purchasedAt, soldAt, updatedAt, deletedAt, syncStatus',
        expenses: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
        otherIncomes: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
        loans: 'id, borrowedAt, dueDate, updatedAt, deletedAt, syncStatus',
        loanRepayments: 'id, loanId, repaidAt, updatedAt, deletedAt, syncStatus',
        accountFundingAllocations:
          'id, accountId, loanId, updatedAt, deletedAt, syncStatus',
        syncConflicts: 'id, entityType, entityId, detectedAt',
        settings: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('accounts')
          .toCollection()
          .modify((acc: Record<string, unknown>) => {
            if (acc.tradeType !== 'purchased' && acc.tradeType !== 'resold') {
              acc.tradeType = 'purchased';
            }
            if (
              acc.fundingSource !== 'personal' &&
              acc.fundingSource !== 'borrowed' &&
              acc.fundingSource !== 'mixed'
            ) {
              acc.fundingSource = 'personal';
            }
          });
      });

    this.version(4)
      .stores({
        accounts:
          'id, tradeType, fundingSource, status, purchasedAt, soldAt, updatedAt, deletedAt, syncStatus',
        expenses: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
        otherIncomes: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
        loans: 'id, borrowedAt, dueDate, updatedAt, deletedAt, syncStatus',
        loanRepayments: 'id, loanId, repaidAt, updatedAt, deletedAt, syncStatus',
        accountFundingAllocations:
          'id, accountId, loanId, updatedAt, deletedAt, syncStatus',
        syncConflicts: 'id, entityType, entityId, detectedAt',
        settings: 'key',
      })
      .upgrade(async (tx) => {
        await tx
          .table('loanRepayments')
          .toCollection()
          .modify((rep: Record<string, unknown>) => {
            const amount =
              typeof rep.amountMinor === 'number' && Number.isSafeInteger(rep.amountMinor)
                ? rep.amountMinor
                : 0;
            const unused =
              typeof rep.unusedBorrowedMinor === 'number' &&
              Number.isSafeInteger(rep.unusedBorrowedMinor) &&
              rep.unusedBorrowedMinor >= 0 &&
              rep.unusedBorrowedMinor <= amount
                ? rep.unusedBorrowedMinor
                : 0;
            rep.unusedBorrowedMinor = unused;
            rep.otherFundsMinor = amount - unused;
          });
      });
  }
}

const dbInstances = new Map<string, EvannFinanceDB>();

export function getDatabaseNameForUser(userId: string | null): string {
  return userId ? `EvannFinanceDB_user_${userId}` : 'EvannFinanceDB_local';
}

export function getDatabaseForUser(userId: string | null): EvannFinanceDB {
  const name = getDatabaseNameForUser(userId);
  let instance = dbInstances.get(name);
  if (!instance) {
    instance = new EvannFinanceDB(name);
    dbInstances.set(name, instance);
  }
  return instance;
}

export let db: EvannFinanceDB = getDatabaseForUser(null);

export function setActiveDatabaseUser(userId: string | null): EvannFinanceDB {
  db = getDatabaseForUser(userId);
  return db;
}

export function getActiveDatabase(): EvannFinanceDB {
  return db;
}

export async function clearUserDatabase(userId: string): Promise<void> {
  const name = getDatabaseNameForUser(userId);
  const instance = dbInstances.get(name);
  if (instance) {
    await instance.transaction(
      'rw',
      [
        instance.accounts,
        instance.expenses,
        instance.otherIncomes,
        instance.loans,
        instance.loanRepayments,
        instance.accountFundingAllocations,
        instance.syncConflicts,
        instance.settings,
      ],
      async () => {
        await instance.accounts.clear();
        await instance.expenses.clear();
        await instance.otherIncomes.clear();
        await instance.loans.clear();
        await instance.loanRepayments.clear();
        await instance.accountFundingAllocations.clear();
        await instance.syncConflicts.clear();
        await instance.settings.clear();
      },
    );
  } else {
    await Dexie.delete(name);
  }
}

function assertNonEmptyText(text: string, label = 'Remark'): string {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error(`${label} cannot be empty.`);
  }
  return trimmed;
}

function assertNonEmptyRemark(remark: string): string {
  return assertNonEmptyText(remark, 'Remark');
}

function assertPositiveMinor(amountMinor: number, label = 'Amount'): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error(`${label} must be a positive amount.`);
  }
  return amountMinor;
}

function assertIsoDate(iso: string, label = 'Date'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`${label} is invalid.`);
  }
  return d.toISOString();
}

function assertOptionalDueDate(dueDate?: string | null): string | null {
  if (!dueDate || !dueDate.trim()) return null;
  const trimmed = dueDate.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new Error('Due date must be a valid calendar date.');
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const check = new Date(y, m - 1, d, 0, 0, 0, 0);
  if (
    check.getFullYear() !== y ||
    check.getMonth() + 1 !== m ||
    check.getDate() !== d
  ) {
    throw new Error('Due date is not a valid calendar date.');
  }
  return trimmed;
}

export interface FundingAllocationInput {
  loanId: string;
  amountMinor: number;
}

async function validateFundingSelection(
  purchaseAmountMinor: number,
  purchasedAtIso: string,
  fundingSource: FundingSource,
  allocations: FundingAllocationInput[],
  database: EvannFinanceDB,
  excludeAccountId?: string,
): Promise<{
  fundingSource: FundingSource;
  normalized: FundingAllocationInput[];
}> {
  if (fundingSource === 'personal') {
    if (allocations.length > 0) {
      throw new Error('Personal funding cannot include loan allocations.');
    }
    return { fundingSource: 'personal', normalized: [] };
  }

  const seenLoans = new Set<string>();
  const normalized: FundingAllocationInput[] = [];
  let totalAllocatedMinor = 0;
  const purchaseMs = new Date(purchasedAtIso).getTime();

  for (const item of allocations) {
    const loanId = item.loanId.trim();
    if (!loanId) {
      throw new Error('Select a valid loan for each allocation.');
    }
    if (seenLoans.has(loanId)) {
      throw new Error('Each loan can only be allocated once per purchase.');
    }
    seenLoans.add(loanId);

    const amountMinor = assertPositiveMinor(item.amountMinor, 'Loan allocation');
    const loan = await database.loans.get(loanId);
    if (!loan || loan.deletedAt) {
      throw new Error('Selected loan record was not found.');
    }

    if (purchaseMs < new Date(loan.borrowedAt).getTime()) {
      throw new Error(
        `Purchase date cannot precede the borrowed date of loan "${loan.lenderName}".`,
      );
    }

    const existingLoanAllocs = await database.accountFundingAllocations
      .where('loanId')
      .equals(loanId)
      .toArray();
    const activeAllocs = existingLoanAllocs.filter((a) => !a.deletedAt);
    const usedElsewhereMinor = activeAllocs
      .filter((a) => a.accountId !== excludeAccountId)
      .reduce((sum, a) => sum + a.amountMinor, 0);

    const repaidFromUnusedMinor = (
      await database.loanRepayments.where('loanId').equals(loanId).toArray()
    )
      .filter((r) => !r.deletedAt)
      .reduce((sum, r) => sum + (r.unusedBorrowedMinor ?? 0), 0);

    const maxAllocatableForLoan = Math.max(
      0,
      loan.principalAmountMinor - usedElsewhereMinor - repaidFromUnusedMinor,
    );

    if (amountMinor > maxAllocatableForLoan) {
      throw new Error(
        `Allocation for "${loan.lenderName}" exceeds remaining unused borrowing funds.`,
      );
    }

    totalAllocatedMinor += amountMinor;
    normalized.push({ loanId, amountMinor });
  }

  if (normalized.length === 0 || totalAllocatedMinor <= 0) {
    throw new Error('Select at least one loan and enter an allocation amount.');
  }

  if (totalAllocatedMinor > purchaseAmountMinor) {
    throw new Error('Total borrowed funding cannot exceed the account purchase price.');
  }

  if (fundingSource === 'borrowed' && totalAllocatedMinor !== purchaseAmountMinor) {
    throw new Error(
      'Borrowed funding allocations must equal the full purchase price. Use Mixed Funds if adding personal funds.',
    );
  }

  if (fundingSource === 'mixed' && totalAllocatedMinor >= purchaseAmountMinor) {
    throw new Error(
      'Mixed funding requires both personal and borrowed funds. Use Borrowed Funds if 100% loan-funded.',
    );
  }

  return { fundingSource, normalized };
}

export function generateRecordId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export interface CreateAccountInput {
  remark: string;
  purchaseAmountMinor: number;
  purchasedAt?: string;
  fundingSource?: FundingSource;
  fundingAllocations?: FundingAllocationInput[];
}

export async function createAccount(
  input: CreateAccountInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
  const purchaseAmountMinor = assertPositiveMinor(
    input.purchaseAmountMinor,
    'Purchase amount',
  );
  const remark = assertNonEmptyRemark(input.remark);
  const purchasedAt = input.purchasedAt
    ? assertIsoDate(input.purchasedAt, 'Purchase date')
    : new Date().toISOString();
  const requestedSource: FundingSource = input.fundingSource ?? 'personal';
  const requestedAllocations = input.fundingAllocations ?? [];

  return database.transaction(
    'rw',
    [
      database.accounts,
      database.loans,
      database.loanRepayments,
      database.accountFundingAllocations,
    ],
    async () => {
      const { fundingSource, normalized } = await validateFundingSelection(
        purchaseAmountMinor,
        purchasedAt,
        requestedSource,
        requestedAllocations,
        database,
      );

      const now = new Date().toISOString();
      const accountId = generateRecordId();
      const record: CodmAccount = {
        id: accountId,
        tradeType: 'purchased',
        fundingSource,
        remark,
        purchaseAmountMinor,
        purchasedAt,
        status: 'unsold',
        sellingAmountMinor: null,
        soldAt: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        version: 1,
        syncStatus: 'pending',
        lastSyncedAt: null,
        serverVersion: null,
      };

      await database.accounts.add(record);

      for (const item of normalized) {
        await database.accountFundingAllocations.add({
          id: generateRecordId(),
          accountId,
          loanId: item.loanId,
          amountMinor: item.amountMinor,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          version: 1,
          syncStatus: 'pending',
          lastSyncedAt: null,
          serverVersion: null,
        });
      }

      return record;
    },
  );
}

export interface CreateResoldAccountInput {
  remark: string;
  supplierCostMinor: number;
  sellingPriceMinor: number;
  occurredAt?: string;
}

/**
 * Records a completed CODM account reselling transaction (zero upfront personal capital).
 */
export async function createResoldAccount(
  input: CreateResoldAccountInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
  const now = new Date().toISOString();
  const eventIso = input.occurredAt ? assertIsoDate(input.occurredAt, 'Date') : now;
  const record: CodmAccount = {
    id: generateRecordId(),
    tradeType: 'resold',
    fundingSource: 'personal',
    remark: assertNonEmptyRemark(input.remark),
    purchaseAmountMinor: assertPositiveMinor(input.supplierCostMinor, 'Supplier cost'),
    purchasedAt: eventIso,
    status: 'sold',
    sellingAmountMinor: assertPositiveMinor(input.sellingPriceMinor, 'Selling price'),
    soldAt: eventIso,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };

  await database.accounts.add(record);
  return record;
}

export interface MarkAccountSoldInput {
  id: string;
  sellingAmountMinor: number;
  soldAt?: string;
}

export async function markAccountSold(
  input: MarkAccountSoldInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
  const existing = await database.accounts.get(input.id);
  if (!existing || existing.deletedAt) {
    throw new Error('Account record not found.');
  }
  if ((existing.tradeType ?? 'purchased') === 'resold') {
    throw new Error('Reselling records are already completed.');
  }
  if (existing.status === 'sold') {
    throw new Error('Account is already marked as sold.');
  }

  const now = new Date().toISOString();
  const updated: CodmAccount = {
    ...existing,
    tradeType: 'purchased',
    fundingSource: existing.fundingSource ?? 'personal',
    status: 'sold',
    sellingAmountMinor: assertPositiveMinor(input.sellingAmountMinor, 'Selling amount'),
    soldAt: input.soldAt ? assertIsoDate(input.soldAt, 'Selling date') : now,
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  };

  await database.accounts.put(updated);
  return updated;
}

export async function undoAccountSale(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
  const existing = await database.accounts.get(id);
  if (!existing || existing.deletedAt) {
    throw new Error('Account record not found.');
  }
  if ((existing.tradeType ?? 'purchased') === 'resold') {
    throw new Error('Cannot undo sale on a reselling record.');
  }
  if (existing.status !== 'sold') {
    throw new Error('Account is not currently sold.');
  }

  const now = new Date().toISOString();
  const updated: CodmAccount = {
    ...existing,
    tradeType: 'purchased',
    fundingSource: existing.fundingSource ?? 'personal',
    status: 'unsold',
    sellingAmountMinor: null,
    soldAt: null,
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  };

  await database.accounts.put(updated);
  return updated;
}

export interface UpdateAccountInput {
  id: string;
  remark: string;
  purchaseAmountMinor: number;
  purchasedAt: string;
  sellingAmountMinor?: number | null;
  soldAt?: string | null;
  fundingSource?: FundingSource;
  fundingAllocations?: FundingAllocationInput[];
}

export async function updateAccount(
  input: UpdateAccountInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
  return database.transaction(
    'rw',
    [
      database.accounts,
      database.loans,
      database.loanRepayments,
      database.accountFundingAllocations,
    ],
    async () => {
      const existing = await database.accounts.get(input.id);
      if (!existing || existing.deletedAt) {
        throw new Error('Account record not found.');
      }

      const now = new Date().toISOString();
      const tradeType = existing.tradeType ?? 'purchased';
      const isResold = tradeType === 'resold';
      const isSold = isResold || existing.status === 'sold';
      const purchasedIso = assertIsoDate(
        input.purchasedAt,
        isResold ? 'Transaction date' : 'Purchase date',
      );
      const purchaseAmountMinor = assertPositiveMinor(
        input.purchaseAmountMinor,
        isResold ? 'Supplier cost' : 'Purchase amount',
      );

      let nextFundingSource: FundingSource = isResold
        ? 'personal'
        : (existing.fundingSource ?? 'personal');

      const existingAllocs = (
        await database.accountFundingAllocations
          .where('accountId')
          .equals(existing.id)
          .toArray()
      ).filter((a) => !a.deletedAt);

      if (input.fundingSource !== undefined || input.fundingAllocations !== undefined) {
        if (isResold) {
          throw new Error('Reselling records cannot use loan funding allocations.');
        }
        const validated = await validateFundingSelection(
          purchaseAmountMinor,
          purchasedIso,
          input.fundingSource ?? nextFundingSource,
          input.fundingAllocations ?? [],
          database,
          existing.id,
        );
        nextFundingSource = validated.fundingSource;

        const existingByLoan = new Map(existingAllocs.map((a) => [a.loanId, a]));
        const nextByLoan = new Map(validated.normalized.map((a) => [a.loanId, a.amountMinor]));

        // Soft-delete removed allocations
        for (const alloc of existingAllocs) {
          if (!nextByLoan.has(alloc.loanId)) {
            await database.accountFundingAllocations.put({
              ...alloc,
              deletedAt: now,
              updatedAt: now,
              version: alloc.version + 1,
              syncStatus: 'pending',
            });
          }
        }

        // Add or update retained allocations
        for (const nextItem of validated.normalized) {
          const prevAlloc = existingByLoan.get(nextItem.loanId);
          if (prevAlloc) {
            if (prevAlloc.amountMinor !== nextItem.amountMinor) {
              await database.accountFundingAllocations.put({
                ...prevAlloc,
                amountMinor: nextItem.amountMinor,
                updatedAt: now,
                version: prevAlloc.version + 1,
                syncStatus: 'pending',
              });
            }
          } else {
            await database.accountFundingAllocations.add({
              id: generateRecordId(),
              accountId: existing.id,
              loanId: nextItem.loanId,
              amountMinor: nextItem.amountMinor,
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
              version: 1,
              syncStatus: 'pending',
              lastSyncedAt: null,
              serverVersion: null,
            });
          }
        }
      } else if (!isResold) {
        const currentAllocated = existingAllocs.reduce((sum, a) => sum + a.amountMinor, 0);
        if (purchaseAmountMinor < currentAllocated) {
          throw new Error(
            'Purchase price cannot be reduced below total allocated loan funding.',
          );
        }
        const purchaseMs = new Date(purchasedIso).getTime();
        for (const alloc of existingAllocs) {
          const loan = await database.loans.get(alloc.loanId);
          if (loan && !loan.deletedAt && purchaseMs < new Date(loan.borrowedAt).getTime()) {
            throw new Error(
              `Purchase date cannot precede the borrowed date of loan "${loan.lenderName}".`,
            );
          }
        }
      }

      const updated: CodmAccount = {
        ...existing,
        tradeType,
        fundingSource: nextFundingSource,
        remark: assertNonEmptyRemark(input.remark),
        purchaseAmountMinor,
        purchasedAt: purchasedIso,
        status: isSold ? 'sold' : 'unsold',
        sellingAmountMinor: isSold
          ? assertPositiveMinor(
              input.sellingAmountMinor ?? existing.sellingAmountMinor ?? 0,
              isResold ? 'Selling price' : 'Selling amount',
            )
          : null,
        soldAt: isResold
          ? purchasedIso
          : isSold
            ? assertIsoDate(input.soldAt ?? existing.soldAt ?? now, 'Selling date')
            : null,
        updatedAt: now,
        version: existing.version + 1,
        syncStatus: 'pending',
      };

      await database.accounts.put(updated);
      return updated;
    },
  );
}

export async function deleteAccount(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  await database.transaction(
    'rw',
    [database.accounts, database.accountFundingAllocations],
    async () => {
      const existing = await database.accounts.get(id);
      if (!existing || existing.deletedAt) return;

      const now = new Date().toISOString();
      await database.accounts.put({
        ...existing,
        tradeType: existing.tradeType ?? 'purchased',
        fundingSource: existing.fundingSource ?? 'personal',
        deletedAt: now,
        updatedAt: now,
        version: existing.version + 1,
        syncStatus: 'pending',
      });

      const activeAllocs = (
        await database.accountFundingAllocations.where('accountId').equals(id).toArray()
      ).filter((a) => !a.deletedAt);

      for (const alloc of activeAllocs) {
        await database.accountFundingAllocations.put({
          ...alloc,
          deletedAt: now,
          updatedAt: now,
          version: alloc.version + 1,
          syncStatus: 'pending',
        });
      }
    },
  );
}

export interface CreateLedgerInput {
  remark: string;
  amountMinor: number;
  occurredAt?: string;
}

export async function createExpense(
  input: CreateLedgerInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<Expense> {
  const now = new Date().toISOString();
  const record: Expense = {
    id: generateRecordId(),
    remark: assertNonEmptyRemark(input.remark),
    amountMinor: assertPositiveMinor(input.amountMinor, 'Expense amount'),
    occurredAt: input.occurredAt ? assertIsoDate(input.occurredAt, 'Expense date') : now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
  await database.expenses.add(record);
  return record;
}

export interface UpdateLedgerInput {
  id: string;
  remark: string;
  amountMinor: number;
  occurredAt: string;
}

export async function updateExpense(
  input: UpdateLedgerInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<Expense> {
  const existing = await database.expenses.get(input.id);
  if (!existing || existing.deletedAt) {
    throw new Error('Expense record not found.');
  }

  const now = new Date().toISOString();
  const updated: Expense = {
    ...existing,
    remark: assertNonEmptyRemark(input.remark),
    amountMinor: assertPositiveMinor(input.amountMinor, 'Expense amount'),
    occurredAt: assertIsoDate(input.occurredAt, 'Expense date'),
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  };
  await database.expenses.put(updated);
  return updated;
}

export async function deleteExpense(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  const existing = await database.expenses.get(id);
  if (!existing || existing.deletedAt) return;

  const now = new Date().toISOString();
  await database.expenses.put({
    ...existing,
    deletedAt: now,
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  });
}

export async function createOtherIncome(
  input: CreateLedgerInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<OtherIncome> {
  const now = new Date().toISOString();
  const record: OtherIncome = {
    id: generateRecordId(),
    remark: assertNonEmptyRemark(input.remark),
    amountMinor: assertPositiveMinor(input.amountMinor, 'Income amount'),
    occurredAt: input.occurredAt ? assertIsoDate(input.occurredAt, 'Income date') : now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
  await database.otherIncomes.add(record);
  return record;
}

export async function updateOtherIncome(
  input: UpdateLedgerInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<OtherIncome> {
  const existing = await database.otherIncomes.get(input.id);
  if (!existing || existing.deletedAt) {
    throw new Error('Income record not found.');
  }

  const now = new Date().toISOString();
  const updated: OtherIncome = {
    ...existing,
    remark: assertNonEmptyRemark(input.remark),
    amountMinor: assertPositiveMinor(input.amountMinor, 'Income amount'),
    occurredAt: assertIsoDate(input.occurredAt, 'Income date'),
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  };
  await database.otherIncomes.put(updated);
  return updated;
}

export async function deleteOtherIncome(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  const existing = await database.otherIncomes.get(id);
  if (!existing || existing.deletedAt) return;

  const now = new Date().toISOString();
  await database.otherIncomes.put({
    ...existing,
    deletedAt: now,
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  });
}

export interface CreateLoanInput {
  lenderName: string;
  principalAmountMinor: number;
  remark?: string;
  borrowedAt?: string;
  dueDate?: string | null;
}

export async function createLoan(
  input: CreateLoanInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<Loan> {
  const now = new Date().toISOString();
  const record: Loan = {
    id: generateRecordId(),
    lenderName: assertNonEmptyText(input.lenderName, 'Lender name'),
    principalAmountMinor: assertPositiveMinor(input.principalAmountMinor, 'Loan amount'),
    remark: (input.remark ?? '').trim(),
    borrowedAt: input.borrowedAt ? assertIsoDate(input.borrowedAt, 'Borrowed date') : now,
    dueDate: assertOptionalDueDate(input.dueDate),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };

  await database.loans.add(record);
  return record;
}

export interface UpdateLoanInput {
  id: string;
  lenderName: string;
  principalAmountMinor: number;
  remark?: string;
  borrowedAt: string;
  dueDate?: string | null;
}

export async function updateLoan(
  input: UpdateLoanInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<Loan> {
  return database.transaction(
    'rw',
    [
      database.loans,
      database.loanRepayments,
      database.accountFundingAllocations,
      database.accounts,
    ],
    async () => {
      const existing = await database.loans.get(input.id);
      if (!existing || existing.deletedAt) {
        throw new Error('Loan record not found.');
      }

      const nextPrincipalMinor = assertPositiveMinor(
        input.principalAmountMinor,
        'Loan amount',
      );
      const nextBorrowedAt = assertIsoDate(input.borrowedAt, 'Borrowed date');
      const nextBorrowedMs = new Date(nextBorrowedAt).getTime();

      const activeRepayments = (
        await database.loanRepayments.where('loanId').equals(input.id).toArray()
      ).filter((r) => !r.deletedAt);

      const repaidTotalMinor = activeRepayments.reduce((sum, r) => sum + r.amountMinor, 0);
      if (nextPrincipalMinor < repaidTotalMinor) {
        throw new Error('Loan amount cannot be less than total repayments already recorded.');
      }

      for (const rep of activeRepayments) {
        if (nextBorrowedMs > new Date(rep.repaidAt).getTime()) {
          throw new Error(
            'Loan borrowed date cannot be moved after an existing repayment date.',
          );
        }
      }

      const activeAllocations = (
        await database.accountFundingAllocations.where('loanId').equals(input.id).toArray()
      ).filter((a) => !a.deletedAt);

      const allocatedTotalMinor = activeAllocations.reduce((sum, a) => sum + a.amountMinor, 0);
      const repaidFromUnusedTotalMinor = activeRepayments.reduce(
        (sum, r) => sum + (r.unusedBorrowedMinor ?? 0),
        0,
      );
      if (nextPrincipalMinor < allocatedTotalMinor + repaidFromUnusedTotalMinor) {
        throw new Error(
          'Loan amount cannot be less than allocated CODM funding plus repayments funded from unused borrowed cash.',
        );
      }

      for (const alloc of activeAllocations) {
        const acc = await database.accounts.get(alloc.accountId);
        if (acc && !acc.deletedAt && nextBorrowedMs > new Date(acc.purchasedAt).getTime()) {
          throw new Error(
            `Loan borrowed date cannot be moved after funded account "${acc.remark}" purchase date.`,
          );
        }
      }

      const now = new Date().toISOString();
      const updated: Loan = {
        ...existing,
        lenderName: assertNonEmptyText(input.lenderName, 'Lender name'),
        principalAmountMinor: nextPrincipalMinor,
        remark: (input.remark ?? '').trim(),
        borrowedAt: nextBorrowedAt,
        dueDate: assertOptionalDueDate(input.dueDate),
        updatedAt: now,
        version: existing.version + 1,
        syncStatus: 'pending',
      };

      await database.loans.put(updated);
      return updated;
    },
  );
}

export async function deleteLoan(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  await database.transaction(
    'rw',
    [database.loans, database.loanRepayments, database.accountFundingAllocations],
    async () => {
      const existing = await database.loans.get(id);
      if (!existing || existing.deletedAt) return;

      const activeRepayments = (
        await database.loanRepayments.where('loanId').equals(id).toArray()
      ).filter((r) => !r.deletedAt);

      const activeAllocations = (
        await database.accountFundingAllocations.where('loanId').equals(id).toArray()
      ).filter((a) => !a.deletedAt);

      if (activeRepayments.length > 0 || activeAllocations.length > 0) {
        throw new Error(
          `Cannot delete "${existing.lenderName}" while ${activeRepayments.length} repayment(s) and ${activeAllocations.length} account funding allocation(s) reference it. Remove or unlink those references first.`,
        );
      }

      const now = new Date().toISOString();
      await database.loans.put({
        ...existing,
        deletedAt: now,
        updatedAt: now,
        version: existing.version + 1,
        syncStatus: 'pending',
      });
    },
  );
}

function normalizeRepaymentSplit(
  amountMinor: number,
  unusedBorrowedMinorInput?: number,
): { unusedBorrowedMinor: number; otherFundsMinor: number } {
  const unused = unusedBorrowedMinorInput ?? 0;
  if (!Number.isSafeInteger(unused) || unused < 0) {
    throw new Error('Repayment from unused borrowed funds cannot be negative.');
  }
  if (unused > amountMinor) {
    throw new Error(
      'Repayment from unused borrowed funds cannot exceed total repayment amount.',
    );
  }
  return {
    unusedBorrowedMinor: unused,
    otherFundsMinor: amountMinor - unused,
  };
}

export interface CreateLoanRepaymentInput {
  loanId: string;
  amountMinor: number;
  unusedBorrowedMinor?: number;
  remark?: string;
  repaidAt?: string;
}

export async function createLoanRepayment(
  input: CreateLoanRepaymentInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<LoanRepayment> {
  const amountMinor = assertPositiveMinor(input.amountMinor, 'Repayment amount');
  const { unusedBorrowedMinor, otherFundsMinor } = normalizeRepaymentSplit(
    amountMinor,
    input.unusedBorrowedMinor,
  );
  const repaidAt = input.repaidAt
    ? assertIsoDate(input.repaidAt, 'Repayment date')
    : new Date().toISOString();

  return database.transaction(
    'rw',
    [database.loans, database.loanRepayments, database.accountFundingAllocations],
    async () => {
      const loan = await database.loans.get(input.loanId);
      if (!loan || loan.deletedAt) {
        throw new Error('Selected loan record was not found.');
      }

      if (new Date(repaidAt).getTime() < new Date(loan.borrowedAt).getTime()) {
        throw new Error('Repayment date cannot precede the loan borrowed date.');
      }

      const activeRepayments = (
        await database.loanRepayments.where('loanId').equals(input.loanId).toArray()
      ).filter((r) => !r.deletedAt);

      const repaidSoFarMinor = activeRepayments.reduce((sum, r) => sum + r.amountMinor, 0);
      const remainingMinor = loan.principalAmountMinor - repaidSoFarMinor;
      if (remainingMinor <= 0) {
        throw new Error('This loan is already fully repaid.');
      }
      if (amountMinor > remainingMinor) {
        throw new Error('Repayment amount exceeds the remaining outstanding balance.');
      }

      if (unusedBorrowedMinor > 0) {
        const allocatedTotalMinor = (
          await database.accountFundingAllocations
            .where('loanId')
            .equals(input.loanId)
            .toArray()
        )
          .filter((a) => !a.deletedAt)
          .reduce((sum, a) => sum + a.amountMinor, 0);

        const repaidFromUnusedSoFarMinor = activeRepayments.reduce(
          (sum, r) => sum + (r.unusedBorrowedMinor ?? 0),
          0,
        );
        const remainingUnusedMinor =
          loan.principalAmountMinor - allocatedTotalMinor - repaidFromUnusedSoFarMinor;

        if (unusedBorrowedMinor > remainingUnusedMinor) {
          throw new Error(
            'Repayment from unused borrowed funds exceeds remaining unused loan funds.',
          );
        }
      }

      const now = new Date().toISOString();
      const record: LoanRepayment = {
        id: generateRecordId(),
        loanId: input.loanId,
        amountMinor,
        unusedBorrowedMinor,
        otherFundsMinor,
        remark: (input.remark ?? '').trim(),
        repaidAt,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        version: 1,
        syncStatus: 'pending',
        lastSyncedAt: null,
        serverVersion: null,
      };

      await database.loanRepayments.add(record);
      return record;
    },
  );
}

export interface UpdateLoanRepaymentInput {
  id: string;
  amountMinor: number;
  unusedBorrowedMinor?: number;
  remark?: string;
  repaidAt: string;
}

export async function updateLoanRepayment(
  input: UpdateLoanRepaymentInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<LoanRepayment> {
  const amountMinor = assertPositiveMinor(input.amountMinor, 'Repayment amount');
  const repaidAt = assertIsoDate(input.repaidAt, 'Repayment date');

  return database.transaction(
    'rw',
    [database.loans, database.loanRepayments, database.accountFundingAllocations],
    async () => {
      const existing = await database.loanRepayments.get(input.id);
      if (!existing || existing.deletedAt) {
        throw new Error('Loan repayment record not found.');
      }

      const { unusedBorrowedMinor, otherFundsMinor } = normalizeRepaymentSplit(
        amountMinor,
        input.unusedBorrowedMinor ?? existing.unusedBorrowedMinor ?? 0,
      );

      const loan = await database.loans.get(existing.loanId);
      if (!loan || loan.deletedAt) {
        throw new Error('Referenced loan record was not found.');
      }

      if (new Date(repaidAt).getTime() < new Date(loan.borrowedAt).getTime()) {
        throw new Error('Repayment date cannot precede the loan borrowed date.');
      }

      const otherRepayments = (
        await database.loanRepayments.where('loanId').equals(existing.loanId).toArray()
      ).filter((r) => !r.deletedAt && r.id !== existing.id);

      const otherRepaidMinor = otherRepayments.reduce((sum, r) => sum + r.amountMinor, 0);
      if (otherRepaidMinor + amountMinor > loan.principalAmountMinor) {
        throw new Error('Repayment amount exceeds remaining outstanding balance.');
      }

      if (unusedBorrowedMinor > 0) {
        const allocatedTotalMinor = (
          await database.accountFundingAllocations
            .where('loanId')
            .equals(existing.loanId)
            .toArray()
        )
          .filter((a) => !a.deletedAt)
          .reduce((sum, a) => sum + a.amountMinor, 0);

        const otherUnusedMinor = otherRepayments.reduce(
          (sum, r) => sum + (r.unusedBorrowedMinor ?? 0),
          0,
        );
        const remainingUnusedMinor =
          loan.principalAmountMinor - allocatedTotalMinor - otherUnusedMinor;

        if (unusedBorrowedMinor > remainingUnusedMinor) {
          throw new Error(
            'Repayment from unused borrowed funds exceeds remaining unused loan funds.',
          );
        }
      }

      const now = new Date().toISOString();
      const updated: LoanRepayment = {
        ...existing,
        amountMinor,
        unusedBorrowedMinor,
        otherFundsMinor,
        remark: (input.remark ?? '').trim(),
        repaidAt,
        updatedAt: now,
        version: existing.version + 1,
        syncStatus: 'pending',
      };

      await database.loanRepayments.put(updated);
      return updated;
    },
  );
}

export async function deleteLoanRepayment(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  const existing = await database.loanRepayments.get(id);
  if (!existing || existing.deletedAt) return;

  const now = new Date().toISOString();
  await database.loanRepayments.put({
    ...existing,
    deletedAt: now,
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  });
}

export async function getSetting(
  key: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<string | null> {
  const entry = await database.settings.get(key);
  return entry ? entry.value : null;
}

export async function setSetting(
  key: string,
  value: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  await database.settings.put({ key, value });
}
