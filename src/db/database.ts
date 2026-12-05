import Dexie, { type Table } from 'dexie';
import type {
  AppSetting,
  CodmAccount,
  Expense,
  OtherIncome,
  SyncConflict,
} from '../types/finance';

export class EvannFinanceDB extends Dexie {
  accounts!: Table<CodmAccount, string>;
  expenses!: Table<Expense, string>;
  otherIncomes!: Table<OtherIncome, string>;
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
        instance.syncConflicts,
        instance.settings,
      ],
      async () => {
        await instance.accounts.clear();
        await instance.expenses.clear();
        await instance.otherIncomes.clear();
        await instance.syncConflicts.clear();
        await instance.settings.clear();
      },
    );
  } else {
    await Dexie.delete(name);
  }
}

function assertNonEmptyRemark(remark: string): string {
  const trimmed = remark.trim();
  if (!trimmed) {
    throw new Error('Remark cannot be empty.');
  }
  return trimmed;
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
}

export async function createAccount(
  input: CreateAccountInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
  const now = new Date().toISOString();
  const record: CodmAccount = {
    id: generateRecordId(),
    tradeType: 'purchased',
    remark: assertNonEmptyRemark(input.remark),
    purchaseAmountMinor: assertPositiveMinor(input.purchaseAmountMinor, 'Purchase amount'),
    purchasedAt: input.purchasedAt ? assertIsoDate(input.purchasedAt, 'Purchase date') : now,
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
  return record;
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
}

export async function updateAccount(
  input: UpdateAccountInput,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<CodmAccount> {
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

  const updated: CodmAccount = {
    ...existing,
    tradeType,
    remark: assertNonEmptyRemark(input.remark),
    purchaseAmountMinor: assertPositiveMinor(
      input.purchaseAmountMinor,
      isResold ? 'Supplier cost' : 'Purchase amount',
    ),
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
}

export async function deleteAccount(
  id: string,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  const existing = await database.accounts.get(id);
  if (!existing || existing.deletedAt) return;

  const now = new Date().toISOString();
  await database.accounts.put({
    ...existing,
    tradeType: existing.tradeType ?? 'purchased',
    deletedAt: now,
    updatedAt: now,
    version: existing.version + 1,
    syncStatus: 'pending',
  });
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
