import type {
  AccountTradeType,
  BackupPayload,
  CodmAccount,
  Expense,
} from '../types/finance';
import { getActiveDatabase, type EvannFinanceDB } from './database';

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isValidIso(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const ms = new Date(val).getTime();
  return !Number.isNaN(ms);
}

function isPositiveSafeInt(val: unknown): val is number {
  return typeof val === 'number' && Number.isSafeInteger(val) && val > 0;
}

function validateAccountRecord(raw: unknown, index: number): CodmAccount {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid account at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`Account ${index} missing valid id.`);
  if (!isNonEmptyString(r.remark)) throw new Error(`Account ${index} missing valid remark.`);
  if (!isPositiveSafeInt(r.purchaseAmountMinor)) {
    throw new Error(`Account ${index} has invalid purchaseAmountMinor.`);
  }
  if (!isValidIso(r.purchasedAt)) {
    throw new Error(`Account ${index} has invalid purchasedAt.`);
  }
  if (r.status !== 'unsold' && r.status !== 'sold') {
    throw new Error(`Account ${index} has invalid status.`);
  }

  let tradeType: AccountTradeType = 'purchased';
  if (r.tradeType !== undefined) {
    if (r.tradeType !== 'purchased' && r.tradeType !== 'resold') {
      throw new Error(`Account ${index} has invalid tradeType.`);
    }
    tradeType = r.tradeType;
  }

  if (tradeType === 'resold' && r.status !== 'sold') {
    throw new Error(`Resold account ${index} must have sold status.`);
  }

  let sellingAmountMinor: number | null = null;
  let soldAt: string | null = null;

  if (r.status === 'sold') {
    if (!isPositiveSafeInt(r.sellingAmountMinor)) {
      throw new Error(`Sold account ${index} missing valid sellingAmountMinor.`);
    }
    if (!isValidIso(r.soldAt)) {
      throw new Error(`Sold account ${index} missing valid soldAt.`);
    }
    sellingAmountMinor = r.sellingAmountMinor;
    soldAt = new Date(r.soldAt).toISOString();
  }

  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    tradeType,
    remark: r.remark.trim(),
    purchaseAmountMinor: r.purchaseAmountMinor,
    purchasedAt: new Date(r.purchasedAt).toISOString(),
    status: r.status,
    sellingAmountMinor,
    soldAt,
    createdAt: isValidIso(r.createdAt) ? new Date(r.createdAt).toISOString() : now,
    updatedAt: isValidIso(r.updatedAt) ? new Date(r.updatedAt).toISOString() : now,
    deletedAt: isValidIso(r.deletedAt) ? new Date(r.deletedAt).toISOString() : null,
    version: typeof r.version === 'number' && r.version >= 1 ? Math.floor(r.version) : 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
}

function validateLedgerRecord(
  raw: unknown,
  label: string,
  index: number,
): Expense {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid ${label} at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`${label} ${index} missing valid id.`);
  if (!isNonEmptyString(r.remark)) throw new Error(`${label} ${index} missing valid remark.`);
  if (!isPositiveSafeInt(r.amountMinor)) {
    throw new Error(`${label} ${index} has invalid amountMinor.`);
  }
  if (!isValidIso(r.occurredAt)) {
    throw new Error(`${label} ${index} has invalid occurredAt.`);
  }

  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    remark: r.remark.trim(),
    amountMinor: r.amountMinor,
    occurredAt: new Date(r.occurredAt).toISOString(),
    createdAt: isValidIso(r.createdAt) ? new Date(r.createdAt).toISOString() : now,
    updatedAt: isValidIso(r.updatedAt) ? new Date(r.updatedAt).toISOString() : now,
    deletedAt: isValidIso(r.deletedAt) ? new Date(r.deletedAt).toISOString() : null,
    version: typeof r.version === 'number' && r.version >= 1 ? Math.floor(r.version) : 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
}

function deduplicateById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      unique.push(item);
    }
  }
  return unique;
}

/**
 * Validates and normalizes an imported JSON backup object.
 * Supports both schemaVersion 1 (legacy purchased-only backups) and schemaVersion 2 (with tradeType).
 */
export function validateBackupPayload(raw: unknown): BackupPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Backup file is not a valid JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.app !== 'EvannFinance') {
    throw new Error('Unrecognized backup file format (expected EvannFinance).');
  }
  if (obj.schemaVersion !== 1 && obj.schemaVersion !== 2) {
    throw new Error(`Unsupported backup schema version: ${String(obj.schemaVersion)}.`);
  }
  if (!Array.isArray(obj.accounts) || !Array.isArray(obj.expenses) || !Array.isArray(obj.otherIncomes)) {
    throw new Error('Backup file is missing required record collections.');
  }

  const accounts = deduplicateById(
    obj.accounts.map((item, idx) => validateAccountRecord(item, idx)),
  );
  const expenses = deduplicateById(
    obj.expenses.map((item, idx) => validateLedgerRecord(item, 'expense', idx)),
  );
  const otherIncomes = deduplicateById(
    obj.otherIncomes.map((item, idx) => validateLedgerRecord(item, 'income', idx)),
  );

  return {
    app: 'EvannFinance',
    schemaVersion: obj.schemaVersion,
    exportedAt: isValidIso(obj.exportedAt)
      ? new Date(obj.exportedAt).toISOString()
      : new Date().toISOString(),
    currency: 'LKR',
    accounts,
    expenses,
    otherIncomes,
  };
}

/**
 * Exports all active (non-deleted) records into a portable JSON backup payload (schemaVersion 2).
 */
export async function exportBackupPayload(
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<BackupPayload> {
  const [accounts, expenses, otherIncomes] = await Promise.all([
    database.accounts.toArray(),
    database.expenses.toArray(),
    database.otherIncomes.toArray(),
  ]);

  return {
    app: 'EvannFinance',
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    currency: 'LKR',
    accounts: accounts
      .filter((a) => !a.deletedAt)
      .map((a) => ({ ...a, tradeType: a.tradeType ?? 'purchased' })),
    expenses: expenses.filter((e) => !e.deletedAt),
    otherIncomes: otherIncomes.filter((i) => !i.deletedAt),
  };
}

/**
 * Atomically replaces local records with the validated backup payload.
 */
export async function importBackupPayload(
  rawJson: string | unknown,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<{ accounts: number; expenses: number; otherIncomes: number }> {
  const parsed: unknown =
    typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const payload = validateBackupPayload(parsed);

  await database.transaction(
    'rw',
    [database.accounts, database.expenses, database.otherIncomes, database.syncConflicts],
    async () => {
      await database.accounts.clear();
      await database.expenses.clear();
      await database.otherIncomes.clear();
      await database.syncConflicts.clear();

      if (payload.accounts.length > 0) {
        await database.accounts.bulkPut(payload.accounts);
      }
      if (payload.expenses.length > 0) {
        await database.expenses.bulkPut(payload.expenses);
      }
      if (payload.otherIncomes.length > 0) {
        await database.otherIncomes.bulkPut(payload.otherIncomes);
      }
    },
  );

  return {
    accounts: payload.accounts.filter((a) => !a.deletedAt).length,
    expenses: payload.expenses.filter((e) => !e.deletedAt).length,
    otherIncomes: payload.otherIncomes.filter((i) => !i.deletedAt).length,
  };
}
