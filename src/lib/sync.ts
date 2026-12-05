import type { SupabaseClient } from '@supabase/supabase-js';
import type { Table } from 'dexie';
import { generateRecordId, getActiveDatabase, type EvannFinanceDB } from '../db/database';
import type {
  AccountTradeType,
  BaseRecord,
  CodmAccount,
  EntityType,
  Expense,
  OtherIncome,
  SyncConflict,
} from '../types/finance';

export interface RemoteDataset {
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
}

export interface RemoteSyncAdapter {
  fetchAll(userId: string): Promise<RemoteDataset>;
  upsertAccount(userId: string, record: CodmAccount): Promise<void>;
  upsertExpense(userId: string, record: Expense): Promise<void>;
  upsertOtherIncome(userId: string, record: OtherIncome): Promise<void>;
}

interface AccountRow {
  id: string;
  user_id: string;
  trade_type?: string | null;
  remark: string;
  purchase_amount_minor: number;
  purchased_at: string;
  status: 'unsold' | 'sold';
  selling_amount_minor: number | null;
  sold_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
  sync_write_token?: string;
}

interface LedgerRow {
  id: string;
  user_id: string;
  remark: string;
  amount_minor: number;
  occurred_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
  sync_write_token?: string;
}

function normalizeIso(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString();
}

function normalizeNullableIso(ts: string | null): string | null {
  return ts === null ? null : normalizeIso(ts);
}

function sameTimestamp(a: string | null, b: string | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return new Date(a).getTime() === new Date(b).getTime();
}

function parseTradeType(raw: string | null | undefined): AccountTradeType | null {
  if (raw === undefined || raw === null || raw === 'purchased') return 'purchased';
  if (raw === 'resold') return 'resold';
  return null;
}

function fromAccountRow(row: AccountRow): CodmAccount | null {
  const tradeType = parseTradeType(row.trade_type);
  if (!tradeType) {
    // Unknown future trade_type: do not coerce or overwrite
    return null;
  }

  return {
    id: row.id,
    tradeType,
    remark: row.remark,
    purchaseAmountMinor: Number(row.purchase_amount_minor),
    purchasedAt: normalizeIso(row.purchased_at),
    status: row.status,
    sellingAmountMinor:
      row.selling_amount_minor === null ? null : Number(row.selling_amount_minor),
    soldAt: normalizeNullableIso(row.sold_at),
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
    deletedAt: normalizeNullableIso(row.deleted_at),
    version: Number(row.version),
    syncStatus: 'synced',
    lastSyncedAt: new Date().toISOString(),
    serverVersion: Number(row.version),
  };
}

function toAccountRow(userId: string, record: CodmAccount): AccountRow {
  return {
    id: record.id,
    user_id: userId,
    trade_type: record.tradeType ?? 'purchased',
    remark: record.remark,
    purchase_amount_minor: record.purchaseAmountMinor,
    purchased_at: record.purchasedAt,
    status: record.status,
    selling_amount_minor: record.sellingAmountMinor,
    sold_at: record.soldAt,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    deleted_at: record.deletedAt,
    version: record.version,
    sync_write_token: `v2:${generateRecordId()}`,
  };
}

function fromLedgerRow(row: LedgerRow): Expense {
  return {
    id: row.id,
    remark: row.remark,
    amountMinor: Number(row.amount_minor),
    occurredAt: normalizeIso(row.occurred_at),
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
    deletedAt: normalizeNullableIso(row.deleted_at),
    version: Number(row.version),
    syncStatus: 'synced',
    lastSyncedAt: new Date().toISOString(),
    serverVersion: Number(row.version),
  };
}

function toLedgerRow(userId: string, record: Expense | OtherIncome): LedgerRow {
  return {
    id: record.id,
    user_id: userId,
    remark: record.remark,
    amount_minor: record.amountMinor,
    occurred_at: record.occurredAt,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    deleted_at: record.deletedAt,
    version: record.version,
  };
}

export function createSupabaseSyncAdapter(client: SupabaseClient): RemoteSyncAdapter {
  return {
    async fetchAll(userId: string): Promise<RemoteDataset> {
      const [accRes, expRes, incRes] = await Promise.all([
        client.from('codm_accounts').select('*').eq('user_id', userId),
        client.from('expenses').select('*').eq('user_id', userId),
        client.from('other_incomes').select('*').eq('user_id', userId),
      ]);

      if (accRes.error) throw new Error(accRes.error.message);
      if (expRes.error) throw new Error(expRes.error.message);
      if (incRes.error) throw new Error(incRes.error.message);

      const accounts = ((accRes.data ?? []) as AccountRow[])
        .map(fromAccountRow)
        .filter((a): a is CodmAccount => a !== null);

      return {
        accounts,
        expenses: ((expRes.data ?? []) as LedgerRow[]).map(fromLedgerRow),
        otherIncomes: ((incRes.data ?? []) as LedgerRow[]).map(fromLedgerRow),
      };
    },

    async upsertAccount(userId: string, record: CodmAccount): Promise<void> {
      const { error } = await client
        .from('codm_accounts')
        .upsert(toAccountRow(userId, record), { onConflict: 'id' });
      if (error) throw new Error(error.message);
    },

    async upsertExpense(userId: string, record: Expense): Promise<void> {
      const { error } = await client
        .from('expenses')
        .upsert(toLedgerRow(userId, record), { onConflict: 'id' });
      if (error) throw new Error(error.message);
    },

    async upsertOtherIncome(userId: string, record: OtherIncome): Promise<void> {
      const { error } = await client
        .from('other_incomes')
        .upsert(toLedgerRow(userId, record), { onConflict: 'id' });
      if (error) throw new Error(error.message);
    },
  };
}

function accountsEqual(a: CodmAccount, b: CodmAccount): boolean {
  return (
    (a.tradeType ?? 'purchased') === (b.tradeType ?? 'purchased') &&
    a.remark === b.remark &&
    a.purchaseAmountMinor === b.purchaseAmountMinor &&
    sameTimestamp(a.purchasedAt, b.purchasedAt) &&
    a.status === b.status &&
    a.sellingAmountMinor === b.sellingAmountMinor &&
    sameTimestamp(a.soldAt, b.soldAt) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

function ledgerEqual(a: Expense | OtherIncome, b: Expense | OtherIncome): boolean {
  return (
    a.remark === b.remark &&
    a.amountMinor === b.amountMinor &&
    sameTimestamp(a.occurredAt, b.occurredAt) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

export interface SyncRunResult {
  pushedCount: number;
  pulledCount: number;
  conflictCount: number;
  syncedAt: string;
}

async function syncEntityCollection<T extends BaseRecord>(
  entityType: EntityType,
  table: Table<T, string>,
  remoteItems: T[],
  pushRemote: (record: T) => Promise<void>,
  isEqual: (a: T, b: T) => boolean,
  database: EvannFinanceDB,
  now: string,
): Promise<{ pushed: number; pulled: number; conflicts: number; errors: string[] }> {
  const localItems = await table.toArray();
  const localMap = new Map<string, T>();
  for (const item of localItems) {
    localMap.set(item.id, item);
  }

  const remoteMap = new Map<string, T>();
  for (const item of remoteItems) {
    if (!remoteMap.has(item.id)) {
      remoteMap.set(item.id, item);
    }
  }

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;
  const errors: string[] = [];

  for (const id of allIds) {
    const local = localMap.get(id);
    const remote = remoteMap.get(id);

    if (!local && remote) {
      await table.put({
        ...remote,
        syncStatus: 'synced',
        serverVersion: remote.version,
        lastSyncedAt: now,
      });
      pulled += 1;
      continue;
    }

    if (local && !remote) {
      if (local.deletedAt !== null && local.serverVersion === null) {
        await table.delete(local.id);
        continue;
      }

      if (local.syncStatus === 'pending') {
        try {
          await pushRemote(local);
          await table.put({
            ...local,
            syncStatus: 'synced',
            serverVersion: local.version,
            lastSyncedAt: now,
          });
          pushed += 1;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : 'Failed to push record.');
        }
      }
      continue;
    }

    if (local && remote) {
      if (local.syncStatus === 'conflict') {
        conflicts += 1;
        continue;
      }

      if (local.syncStatus === 'synced') {
        if (
          remote.version > (local.serverVersion ?? 0) ||
          !sameTimestamp(remote.updatedAt, local.updatedAt) ||
          !isEqual(local as never, remote as never)
        ) {
          await table.put({
            ...remote,
            syncStatus: 'synced',
            serverVersion: remote.version,
            lastSyncedAt: now,
          });
          pulled += 1;
        }
        continue;
      }

      const remoteChanged =
        local.serverVersion === null || remote.version !== local.serverVersion;

      if (!remoteChanged) {
        try {
          await pushRemote(local);
          await table.put({
            ...local,
            syncStatus: 'synced',
            serverVersion: local.version,
            lastSyncedAt: now,
          });
          pushed += 1;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : 'Failed to push update.');
        }
        continue;
      }

      if (isEqual(local as never, remote as never)) {
        const mergedVersion = Math.max(local.version, remote.version);
        await table.put({
          ...local,
          version: mergedVersion,
          syncStatus: 'synced',
          serverVersion: remote.version,
          lastSyncedAt: now,
        });
        continue;
      }

      const conflictId = `${entityType}:${id}`;
      const conflictRecord: SyncConflict = {
        id: conflictId,
        entityType,
        entityId: id,
        localRecord: local as unknown as CodmAccount | Expense | OtherIncome,
        remoteRecord: remote as unknown as CodmAccount | Expense | OtherIncome,
        detectedAt: now,
        reason: 'Both local offline changes and cloud changes modified this record.',
      };

      await table.put({
        ...local,
        syncStatus: 'conflict',
      });
      await database.syncConflicts.put(conflictRecord);
      conflicts += 1;
    }
  }

  return { pushed, pulled, conflicts, errors };
}

/**
 * Runs a full bidirectional synchronization pass against a RemoteSyncAdapter.
 */
export async function runSync(
  userId: string,
  adapter: RemoteSyncAdapter,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<SyncRunResult> {
  const now = new Date().toISOString();
  const remote = await adapter.fetchAll(userId);

  const accRes = await syncEntityCollection<CodmAccount>(
    'account',
    database.accounts,
    remote.accounts,
    (r) => adapter.upsertAccount(userId, r),
    accountsEqual,
    database,
    now,
  );

  const expRes = await syncEntityCollection<Expense>(
    'expense',
    database.expenses,
    remote.expenses,
    (r) => adapter.upsertExpense(userId, r),
    ledgerEqual,
    database,
    now,
  );

  const incRes = await syncEntityCollection<OtherIncome>(
    'income',
    database.otherIncomes,
    remote.otherIncomes,
    (r) => adapter.upsertOtherIncome(userId, r),
    ledgerEqual,
    database,
    now,
  );

  const allErrors = [...accRes.errors, ...expRes.errors, ...incRes.errors];
  if (allErrors.length > 0) {
    throw new Error(allErrors[0]);
  }

  const totalConflicts = await database.syncConflicts.count();

  return {
    pushedCount: accRes.pushed + expRes.pushed + incRes.pushed,
    pulledCount: accRes.pulled + expRes.pulled + incRes.pulled,
    conflictCount: totalConflicts,
    syncedAt: now,
  };
}

/**
 * Resolves a stored synchronization conflict by explicitly keeping either local or remote version.
 */
export async function resolveSyncConflict(
  conflictId: string,
  resolution: 'keep_local' | 'keep_remote',
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<void> {
  const conflict = await database.syncConflicts.get(conflictId);
  if (!conflict) {
    throw new Error('Conflict record not found.');
  }

  const now = new Date().toISOString();

  const applyToTable = async <T extends BaseRecord>(
    table: Table<T, string>,
    localRec: T,
    remoteRec: T,
  ) => {
    if (resolution === 'keep_remote') {
      await table.put({
        ...remoteRec,
        syncStatus: 'synced',
        serverVersion: remoteRec.version,
        lastSyncedAt: now,
      });
    } else {
      const nextVersion = Math.max(localRec.version, remoteRec.version) + 1;
      await table.put({
        ...localRec,
        version: nextVersion,
        updatedAt: now,
        syncStatus: 'pending',
        serverVersion: remoteRec.version,
      });
    }
  };

  if (conflict.entityType === 'account') {
    await applyToTable(
      database.accounts,
      conflict.localRecord as CodmAccount,
      conflict.remoteRecord as CodmAccount,
    );
  } else if (conflict.entityType === 'expense') {
    await applyToTable(
      database.expenses,
      conflict.localRecord as Expense,
      conflict.remoteRecord as Expense,
    );
  } else {
    await applyToTable(
      database.otherIncomes,
      conflict.localRecord as OtherIncome,
      conflict.remoteRecord as OtherIncome,
    );
  }

  await database.syncConflicts.delete(conflictId);
}
