import type { SupabaseClient } from '@supabase/supabase-js';
import type { Table } from 'dexie';
import { generateRecordId, getActiveDatabase, type EvannFinanceDB } from '../db/database';
import type {
  AccountFundingAllocation,
  AccountTradeType,
  BaseRecord,
  CodmAccount,
  EntityType,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
  OtherIncome,
  SyncConflict,
  SyncEntityRecord,
} from '../types/finance';

export interface RemoteDataset {
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
  loans: Loan[];
  loanRepayments: LoanRepayment[];
  accountFundingAllocations: AccountFundingAllocation[];
}

export interface RemoteSyncAdapter {
  fetchAll(userId: string): Promise<RemoteDataset>;
  upsertAccountWithAllocations(
    userId: string,
    record: CodmAccount,
    activeAllocations: AccountFundingAllocation[],
  ): Promise<number>;
  upsertExpense(userId: string, record: Expense): Promise<void>;
  upsertOtherIncome(userId: string, record: OtherIncome): Promise<void>;
  upsertLoan(userId: string, record: Loan): Promise<number>;
  upsertLoanRepayment(userId: string, record: LoanRepayment): Promise<number>;
}

interface AccountRow {
  id: string;
  user_id: string;
  trade_type?: string | null;
  funding_source?: string | null;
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
}

interface LoanRow {
  id: string;
  user_id: string;
  lender_name: string;
  principal_amount_minor: number;
  remark: string;
  borrowed_at: string;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
}

interface LoanRepaymentRow {
  id: string;
  user_id: string;
  loan_id: string;
  amount_minor: number;
  unused_borrowed_minor?: number | null;
  other_funds_minor?: number | null;
  remark: string;
  repaid_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
}

interface AccountFundingAllocationRow {
  id: string;
  user_id: string;
  account_id: string;
  loan_id: string;
  amount_minor: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
}

function normalizeIso(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString();
}

function normalizeNullableIso(ts: string | null): string | null {
  return ts === null ? null : normalizeIso(ts);
}

function normalizeNullableDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return raw.slice(0, 10);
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

function parseFundingSource(raw: string | null | undefined): FundingSource | null {
  if (raw === undefined || raw === null || raw === 'personal') return 'personal';
  if (raw === 'borrowed' || raw === 'mixed') return raw;
  return null;
}

function makeWriteToken(): string {
  return `v3:${generateRecordId()}`;
}

function isTransientLockError(message: string, code?: string): boolean {
  if (code === '40001' || code === '40P01') return true;
  const lower = message.toLowerCase();
  return lower.includes('deadlock detected') || lower.includes('could not serialize');
}

async function withTransientLockRetry<T>(
  operation: () => Promise<{ data: T; error: { message: string; code?: string } | null }>,
  maxRetries = 2,
): Promise<T> {
  let attempt = 0;
  while (true) {
    const { data, error } = await operation();
    if (!error) return data;
    if (attempt >= maxRetries || !isTransientLockError(error.message, error.code)) {
      throw new Error(error.message);
    }
    attempt += 1;
    await new Promise((r) => setTimeout(r, 40 * attempt + Math.floor(Math.random() * 40)));
  }
}

function fromAccountRow(row: AccountRow): CodmAccount | null {
  const tradeType = parseTradeType(row.trade_type);
  const fundingSource = parseFundingSource(row.funding_source);
  if (!tradeType || !fundingSource) {
    return null;
  }

  return {
    id: row.id,
    tradeType,
    fundingSource,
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

function fromLoanRow(row: LoanRow): Loan {
  return {
    id: row.id,
    lenderName: row.lender_name,
    principalAmountMinor: Number(row.principal_amount_minor),
    remark: row.remark ?? '',
    borrowedAt: normalizeIso(row.borrowed_at),
    dueDate: normalizeNullableDate(row.due_date),
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
    deletedAt: normalizeNullableIso(row.deleted_at),
    version: Number(row.version),
    syncStatus: 'synced',
    lastSyncedAt: new Date().toISOString(),
    serverVersion: Number(row.version),
  };
}

function fromLoanRepaymentRow(row: LoanRepaymentRow): LoanRepayment {
  const amountMinor = Number(row.amount_minor);
  const unusedBorrowedMinor = Number(row.unused_borrowed_minor ?? 0);
  const otherFundsMinor =
    row.other_funds_minor !== undefined && row.other_funds_minor !== null
      ? Number(row.other_funds_minor)
      : amountMinor - unusedBorrowedMinor;

  return {
    id: row.id,
    loanId: row.loan_id,
    amountMinor,
    unusedBorrowedMinor,
    otherFundsMinor,
    remark: row.remark ?? '',
    repaidAt: normalizeIso(row.repaid_at),
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
    deletedAt: normalizeNullableIso(row.deleted_at),
    version: Number(row.version),
    syncStatus: 'synced',
    lastSyncedAt: new Date().toISOString(),
    serverVersion: Number(row.version),
  };
}

function fromAllocationRow(
  row: AccountFundingAllocationRow,
): AccountFundingAllocation {
  return {
    id: row.id,
    accountId: row.account_id,
    loanId: row.loan_id,
    amountMinor: Number(row.amount_minor),
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
    deletedAt: normalizeNullableIso(row.deleted_at),
    version: Number(row.version),
    syncStatus: 'synced',
    lastSyncedAt: new Date().toISOString(),
    serverVersion: Number(row.version),
  };
}

export function createSupabaseSyncAdapter(client: SupabaseClient): RemoteSyncAdapter {
  return {
    async fetchAll(userId: string): Promise<RemoteDataset> {
      const [accRes, expRes, incRes, loanRes, repRes, allocRes] = await Promise.all([
        client.from('codm_accounts').select('*').eq('user_id', userId),
        client.from('expenses').select('*').eq('user_id', userId),
        client.from('other_incomes').select('*').eq('user_id', userId),
        client.from('loans').select('*').eq('user_id', userId),
        client.from('loan_repayments').select('*').eq('user_id', userId),
        client.from('account_funding_allocations').select('*').eq('user_id', userId),
      ]);

      if (accRes.error) throw new Error(accRes.error.message);
      if (expRes.error) throw new Error(expRes.error.message);
      if (incRes.error) throw new Error(incRes.error.message);
      if (loanRes.error) throw new Error(loanRes.error.message);
      if (repRes.error) throw new Error(repRes.error.message);
      if (allocRes.error) throw new Error(allocRes.error.message);

      const accounts = ((accRes.data ?? []) as AccountRow[])
        .map(fromAccountRow)
        .filter((a): a is CodmAccount => a !== null);

      return {
        accounts,
        expenses: ((expRes.data ?? []) as LedgerRow[]).map(fromLedgerRow),
        otherIncomes: ((incRes.data ?? []) as LedgerRow[]).map(fromLedgerRow),
        loans: ((loanRes.data ?? []) as LoanRow[]).map(fromLoanRow),
        loanRepayments: ((repRes.data ?? []) as LoanRepaymentRow[]).map(
          fromLoanRepaymentRow,
        ),
        accountFundingAllocations: (
          (allocRes.data ?? []) as AccountFundingAllocationRow[]
        ).map(fromAllocationRow),
      };
    },

    async upsertAccountWithAllocations(
      _userId: string,
      record: CodmAccount,
      activeAllocations: AccountFundingAllocation[],
    ): Promise<number> {
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_account_with_allocations', {
          p_id: record.id,
          p_trade_type: record.tradeType ?? 'purchased',
          p_funding_source: record.fundingSource ?? 'personal',
          p_remark: record.remark,
          p_purchase_amount_minor: record.purchaseAmountMinor,
          p_purchased_at: record.purchasedAt,
          p_status: record.status,
          p_selling_amount_minor: record.sellingAmountMinor,
          p_sold_at: record.soldAt,
          p_created_at: record.createdAt,
          p_updated_at: record.updatedAt,
          p_deleted_at: record.deletedAt,
          p_version: record.version,
          p_expected_server_version: record.serverVersion,
          p_sync_write_token: makeWriteToken(),
          p_allocations: record.deletedAt
            ? []
            : activeAllocations.map((a) => ({
                id: a.id,
                loan_id: a.loanId,
                amount_minor: a.amountMinor,
                created_at: a.createdAt,
                updated_at: a.updatedAt,
                version: a.version,
              })),
        }),
      );
      return Number(data ?? record.version);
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

    async upsertLoan(_userId: string, record: Loan): Promise<number> {
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_loan_record', {
          p_id: record.id,
          p_lender_name: record.lenderName,
          p_principal_amount_minor: record.principalAmountMinor,
          p_remark: record.remark ?? '',
          p_borrowed_at: record.borrowedAt,
          p_due_date: record.dueDate,
          p_created_at: record.createdAt,
          p_updated_at: record.updatedAt,
          p_deleted_at: record.deletedAt,
          p_version: record.version,
          p_expected_server_version: record.serverVersion,
          p_sync_write_token: makeWriteToken(),
        }),
      );
      return Number(data ?? record.version);
    },

    async upsertLoanRepayment(_userId: string, record: LoanRepayment): Promise<number> {
      const unused = record.unusedBorrowedMinor ?? 0;
      const other = record.otherFundsMinor ?? record.amountMinor - unused;
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_loan_repayment_record', {
          p_id: record.id,
          p_loan_id: record.loanId,
          p_amount_minor: record.amountMinor,
          p_unused_borrowed_minor: unused,
          p_other_funds_minor: other,
          p_remark: record.remark ?? '',
          p_repaid_at: record.repaidAt,
          p_created_at: record.createdAt,
          p_updated_at: record.updatedAt,
          p_deleted_at: record.deletedAt,
          p_version: record.version,
          p_expected_server_version: record.serverVersion,
          p_sync_write_token: makeWriteToken(),
        }),
      );
      return Number(data ?? record.version);
    },
  };
}

function accountsEqual(a: CodmAccount, b: CodmAccount): boolean {
  return (
    (a.tradeType ?? 'purchased') === (b.tradeType ?? 'purchased') &&
    (a.fundingSource ?? 'personal') === (b.fundingSource ?? 'personal') &&
    a.remark === b.remark &&
    a.purchaseAmountMinor === b.purchaseAmountMinor &&
    sameTimestamp(a.purchasedAt, b.purchasedAt) &&
    a.status === b.status &&
    a.sellingAmountMinor === b.sellingAmountMinor &&
    sameTimestamp(a.soldAt, b.soldAt) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

function allocationListsEqual(
  a: AccountFundingAllocation[],
  b: AccountFundingAllocation[],
): boolean {
  const activeA = a.filter((x) => !x.deletedAt);
  const activeB = b.filter((x) => !x.deletedAt);
  if (activeA.length !== activeB.length) return false;
  const mapB = new Map(activeB.map((x) => [x.loanId, x.amountMinor]));
  for (const item of activeA) {
    if (mapB.get(item.loanId) !== item.amountMinor) return false;
  }
  return true;
}

function ledgerEqual(a: Expense | OtherIncome, b: Expense | OtherIncome): boolean {
  return (
    a.remark === b.remark &&
    a.amountMinor === b.amountMinor &&
    sameTimestamp(a.occurredAt, b.occurredAt) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

function loansEqual(a: Loan, b: Loan): boolean {
  return (
    a.lenderName === b.lenderName &&
    a.principalAmountMinor === b.principalAmountMinor &&
    (a.remark ?? '') === (b.remark ?? '') &&
    sameTimestamp(a.borrowedAt, b.borrowedAt) &&
    (a.dueDate ?? null) === (b.dueDate ?? null) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

function repaymentsEqual(a: LoanRepayment, b: LoanRepayment): boolean {
  return (
    a.loanId === b.loanId &&
    a.amountMinor === b.amountMinor &&
    (a.unusedBorrowedMinor ?? 0) === (b.unusedBorrowedMinor ?? 0) &&
    (a.otherFundsMinor ?? a.amountMinor) === (b.otherFundsMinor ?? b.amountMinor) &&
    (a.remark ?? '') === (b.remark ?? '') &&
    sameTimestamp(a.repaidAt, b.repaidAt) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

export interface SyncRunResult {
  pushedCount: number;
  pulledCount: number;
  conflictCount: number;
  syncedAt: string;
}

async function prePushSoftDeletedRepayments(
  table: Table<LoanRepayment, string>,
  remoteItems: LoanRepayment[],
  pushRemote: (record: LoanRepayment) => Promise<number>,
  now: string,
): Promise<{ pushed: number; pushedIds: Set<string>; errors: string[] }> {
  const localItems = await table.toArray();
  const remoteMap = new Map(remoteItems.map((item) => [item.id, item]));
  let pushed = 0;
  const pushedIds = new Set<string>();
  const errors: string[] = [];

  for (const local of localItems) {
    if (local.syncStatus !== 'pending') continue;
    const remote = remoteMap.get(local.id);
    if (!remote) continue;

    const remoteChanged =
      local.serverVersion === null || remote.version !== local.serverVersion;
    if (remoteChanged) continue;

    const releasesUnusedCapacity =
      local.deletedAt !== null ||
      (local.unusedBorrowedMinor ?? 0) < (remote.unusedBorrowedMinor ?? 0);
    if (!releasesUnusedCapacity) continue;

    try {
      const committedVersion = await pushRemote(local);
      await table.put({
        ...local,
        version: committedVersion,
        syncStatus: 'synced',
        serverVersion: committedVersion,
        lastSyncedAt: now,
      });
      pushed += 1;
      pushedIds.add(local.id);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Failed to push repayment delete.');
    }
  }

  return { pushed, pushedIds, errors };
}

async function syncEntityCollection<T extends BaseRecord>(
  entityType: EntityType,
  table: Table<T, string>,
  remoteItems: T[],
  pushRemote: (record: T) => Promise<number | void>,
  isEqual: (a: T, b: T) => boolean,
  database: EvannFinanceDB,
  now: string,
  skipIds?: Set<string>,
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
    if (skipIds?.has(id)) continue;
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
          const resVer = await pushRemote(local);
          const committedVer = typeof resVer === 'number' ? resVer : local.version;
          await table.put({
            ...local,
            version: committedVer,
            syncStatus: 'synced',
            serverVersion: committedVer,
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
          const resVer = await pushRemote(local);
          const committedVer = typeof resVer === 'number' ? resVer : local.version;
          await table.put({
            ...local,
            version: committedVer,
            syncStatus: 'synced',
            serverVersion: committedVer,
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
        localRecord: local as unknown as SyncEntityRecord,
        remoteRecord: remote as unknown as SyncEntityRecord,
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
 * Replaces an account's local allocations cleanly inside a Dexie transaction when pulling/resolving from cloud.
 */
async function replaceLocalAccountAllocations(
  accountId: string,
  remoteActiveAllocs: AccountFundingAllocation[],
  database: EvannFinanceDB,
  now: string,
): Promise<void> {
  const existingLocal = await database.accountFundingAllocations
    .where('accountId')
    .equals(accountId)
    .toArray();
  const remoteIds = new Set(remoteActiveAllocs.map((a) => a.id));

  for (const prev of existingLocal) {
    if (!remoteIds.has(prev.id)) {
      await database.accountFundingAllocations.delete(prev.id);
    }
  }
  for (const rem of remoteActiveAllocs) {
    await database.accountFundingAllocations.put({
      ...rem,
      syncStatus: 'synced',
      serverVersion: rem.version,
      lastSyncedAt: now,
    });
  }
}

/**
 * Synchronizes CODM accounts together with their AccountFundingAllocations atomically
 * via upsertAccountWithAllocations. Never allows a split parent/child partial write.
 */
async function syncAccountBundles(
  userId: string,
  adapter: RemoteSyncAdapter,
  remoteAccounts: CodmAccount[],
  remoteAllocs: AccountFundingAllocation[],
  database: EvannFinanceDB,
  now: string,
  onlyPreReleases: boolean,
  skipIds?: Set<string>,
): Promise<{
  pushed: number;
  pulled: number;
  conflicts: number;
  pushedIds: Set<string>;
  errors: string[];
}> {
  const [localAccounts, localAllocs] = await Promise.all([
    database.accounts.toArray(),
    database.accountFundingAllocations.toArray(),
  ]);

  const localAccMap = new Map(localAccounts.map((a) => [a.id, a]));
  const remoteAccMap = new Map(remoteAccounts.map((a) => [a.id, a]));

  const localAllocsByAcc = new Map<string, AccountFundingAllocation[]>();
  for (const al of localAllocs) {
    const list = localAllocsByAcc.get(al.accountId) ?? [];
    list.push(al);
    localAllocsByAcc.set(al.accountId, list);
  }

  const remoteAllocsByAcc = new Map<string, AccountFundingAllocation[]>();
  for (const al of remoteAllocs) {
    if (al.deletedAt) continue;
    const list = remoteAllocsByAcc.get(al.accountId) ?? [];
    list.push(al);
    remoteAllocsByAcc.set(al.accountId, list);
  }

  const allIds = new Set<string>([...localAccMap.keys(), ...remoteAccMap.keys()]);
  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;
  const pushedIds = new Set<string>();
  const errors: string[] = [];

  for (const id of allIds) {
    if (skipIds?.has(id)) continue;
    const local = localAccMap.get(id);
    const remote = remoteAccMap.get(id);
    const localAccAllocs = localAllocsByAcc.get(id) ?? [];
    const localActiveAllocs = localAccAllocs.filter((a) => !a.deletedAt);
    const remoteActiveAllocs = remoteAllocsByAcc.get(id) ?? [];

    if (onlyPreReleases) {
      // Pass 1 only processes existing remote accounts whose update/deletion RELEASES loan capacity
      if (!local || !remote || local.syncStatus === 'conflict') continue;
      const hasPending =
        local.syncStatus === 'pending' ||
        localAccAllocs.some((a) => a.syncStatus === 'pending');
      if (!hasPending) continue;
      const remoteChanged =
        local.serverVersion === null || remote.version !== local.serverVersion;
      if (remoteChanged) continue;

      const localBorrowedTotal = local.deletedAt
        ? 0
        : localActiveAllocs.reduce((sum, a) => sum + a.amountMinor, 0);
      const remoteBorrowedTotal = remote.deletedAt
        ? 0
        : remoteActiveAllocs.reduce((sum, a) => sum + a.amountMinor, 0);

      if (local.deletedAt === null && localBorrowedTotal >= remoteBorrowedTotal) {
        continue;
      }
    }

    if (!local && remote) {
      await database.transaction(
        'rw',
        [database.accounts, database.accountFundingAllocations],
        async () => {
          await database.accounts.put({
            ...remote,
            syncStatus: 'synced',
            serverVersion: remote.version,
            lastSyncedAt: now,
          });
          await replaceLocalAccountAllocations(id, remoteActiveAllocs, database, now);
        },
      );
      pulled += 1;
      continue;
    }

    if (local && !remote) {
      if (local.deletedAt !== null && local.serverVersion === null) {
        await database.transaction(
          'rw',
          [database.accounts, database.accountFundingAllocations],
          async () => {
            await database.accounts.delete(local.id);
            for (const al of localAccAllocs) {
              await database.accountFundingAllocations.delete(al.id);
            }
          },
        );
        continue;
      }

      if (
        local.syncStatus === 'pending' ||
        localAccAllocs.some((a) => a.syncStatus === 'pending')
      ) {
        try {
          const committedVer = await adapter.upsertAccountWithAllocations(
            userId,
            local,
            localActiveAllocs,
          );
          await database.transaction(
            'rw',
            [database.accounts, database.accountFundingAllocations],
            async () => {
              await database.accounts.put({
                ...local,
                version: committedVer,
                syncStatus: 'synced',
                serverVersion: committedVer,
                lastSyncedAt: now,
              });
              for (const al of localAccAllocs) {
                if (local.deletedAt || al.deletedAt) {
                  await database.accountFundingAllocations.delete(al.id);
                } else {
                  await database.accountFundingAllocations.put({
                    ...al,
                    syncStatus: 'synced',
                    serverVersion: al.version,
                    lastSyncedAt: now,
                  });
                }
              }
            },
          );
          pushed += 1;
          pushedIds.add(id);
        } catch (err) {
          errors.push(err instanceof Error ? err.message : 'Failed to push account.');
        }
      }
      continue;
    }

    if (local && remote) {
      if (local.syncStatus === 'conflict') {
        conflicts += 1;
        continue;
      }

      const hasPending =
        local.syncStatus === 'pending' ||
        localAccAllocs.some((a) => a.syncStatus === 'pending');

      if (!hasPending) {
        if (
          remote.version > (local.serverVersion ?? 0) ||
          !sameTimestamp(remote.updatedAt, local.updatedAt) ||
          !accountsEqual(local, remote) ||
          !allocationListsEqual(localActiveAllocs, remoteActiveAllocs)
        ) {
          await database.transaction(
            'rw',
            [database.accounts, database.accountFundingAllocations],
            async () => {
              await database.accounts.put({
                ...remote,
                syncStatus: 'synced',
                serverVersion: remote.version,
                lastSyncedAt: now,
              });
              await replaceLocalAccountAllocations(id, remoteActiveAllocs, database, now);
            },
          );
          pulled += 1;
        }
        continue;
      }

      const remoteChanged =
        local.serverVersion === null || remote.version !== local.serverVersion;

      if (!remoteChanged) {
        try {
          const committedVer = await adapter.upsertAccountWithAllocations(
            userId,
            local,
            localActiveAllocs,
          );
          await database.transaction(
            'rw',
            [database.accounts, database.accountFundingAllocations],
            async () => {
              await database.accounts.put({
                ...local,
                version: committedVer,
                syncStatus: 'synced',
                serverVersion: committedVer,
                lastSyncedAt: now,
              });
              for (const al of localAccAllocs) {
                if (local.deletedAt || al.deletedAt) {
                  await database.accountFundingAllocations.delete(al.id);
                } else {
                  await database.accountFundingAllocations.put({
                    ...al,
                    syncStatus: 'synced',
                    serverVersion: al.version,
                    lastSyncedAt: now,
                  });
                }
              }
            },
          );
          pushed += 1;
          pushedIds.add(id);
        } catch (err) {
          errors.push(err instanceof Error ? err.message : 'Failed to push account update.');
        }
        continue;
      }

      if (
        accountsEqual(local, remote) &&
        allocationListsEqual(localActiveAllocs, remoteActiveAllocs)
      ) {
        const mergedVersion = Math.max(local.version, remote.version);
        await database.transaction(
          'rw',
          [database.accounts, database.accountFundingAllocations],
          async () => {
            await database.accounts.put({
              ...local,
              version: mergedVersion,
              syncStatus: 'synced',
              serverVersion: remote.version,
              lastSyncedAt: now,
            });
            await replaceLocalAccountAllocations(id, remoteActiveAllocs, database, now);
          },
        );
        continue;
      }

      const conflictRecord: SyncConflict = {
        id: `account:${id}`,
        entityType: 'account',
        entityId: id,
        localRecord: local,
        remoteRecord: remote,
        localAllocations: localActiveAllocs,
        remoteAllocations: remoteActiveAllocs,
        detectedAt: now,
        reason: 'Both local offline changes and cloud changes modified this account.',
      };

      await database.transaction(
        'rw',
        [database.accounts, database.syncConflicts],
        async () => {
          await database.accounts.put({
            ...local,
            syncStatus: 'conflict',
          });
          await database.syncConflicts.put(conflictRecord);
        },
      );
      conflicts += 1;
    }
  }

  return { pushed, pulled, conflicts, pushedIds, errors };
}

/**
 * Runs a full transaction-safe bidirectional synchronization pass against a RemoteSyncAdapter.
 * - Pass 1: Push safe repayment deletes & account deletes/allocation shrinks (releasing capacity).
 * - Pass 2: Sync parent loans, expenses, and other incomes.
 * - Pass 3: Atomically sync accounts + their complete funding allocations bundles via RPC.
 * - Pass 4: Sync remaining loan repayments.
 */
export async function runSync(
  userId: string,
  adapter: RemoteSyncAdapter,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<SyncRunResult> {
  const now = new Date().toISOString();
  const remote = await adapter.fetchAll(userId);
  const remoteAccounts = remote.accounts ?? [];
  const remoteLoans = remote.loans ?? [];
  const remoteRepayments = remote.loanRepayments ?? [];
  const remoteAllocations = remote.accountFundingAllocations ?? [];

  // Pass 1: Child soft-deletes & account capacity releases first
  const preRep = await prePushSoftDeletedRepayments(
    database.loanRepayments,
    remoteRepayments,
    (r) => adapter.upsertLoanRepayment(userId, r),
    now,
  );
  const preAcc = await syncAccountBundles(
    userId,
    adapter,
    remoteAccounts,
    remoteAllocations,
    database,
    now,
    true,
  );

  // Pass 2: Parents (loans, expenses, otherIncomes)
  const loanRes = await syncEntityCollection<Loan>(
    'loan',
    database.loans,
    remoteLoans,
    (r) => adapter.upsertLoan(userId, r),
    loansEqual,
    database,
    now,
  );

  const expRes = await syncEntityCollection<Expense>(
    'expense',
    database.expenses,
    remote.expenses ?? [],
    (r) => adapter.upsertExpense(userId, r),
    ledgerEqual,
    database,
    now,
  );

  const incRes = await syncEntityCollection<OtherIncome>(
    'income',
    database.otherIncomes,
    remote.otherIncomes ?? [],
    (r) => adapter.upsertOtherIncome(userId, r),
    ledgerEqual,
    database,
    now,
  );

  // Pass 3: Atomic account + allocations bundles
  const accRes = await syncAccountBundles(
    userId,
    adapter,
    remoteAccounts,
    remoteAllocations,
    database,
    now,
    false,
    preAcc.pushedIds,
  );

  // Pass 4: Loan repayments (depend on loans existing)
  const repRes = await syncEntityCollection<LoanRepayment>(
    'loan_repayment',
    database.loanRepayments,
    remoteRepayments,
    (r) => adapter.upsertLoanRepayment(userId, r),
    repaymentsEqual,
    database,
    now,
    preRep.pushedIds,
  );

  const allErrors = [
    ...preRep.errors,
    ...preAcc.errors,
    ...loanRes.errors,
    ...expRes.errors,
    ...incRes.errors,
    ...accRes.errors,
    ...repRes.errors,
  ];
  if (allErrors.length > 0) {
    throw new Error(allErrors[0]);
  }

  const totalConflicts = await database.syncConflicts.count();

  return {
    pushedCount:
      preRep.pushed +
      preAcc.pushed +
      loanRes.pushed +
      expRes.pushed +
      incRes.pushed +
      accRes.pushed +
      repRes.pushed,
    pulledCount:
      preAcc.pulled +
      loanRes.pulled +
      expRes.pulled +
      incRes.pulled +
      accRes.pulled +
      repRes.pulled,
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
    await database.transaction(
      'rw',
      [database.accounts, database.accountFundingAllocations, database.syncConflicts],
      async () => {
        await applyToTable(
          database.accounts,
          conflict.localRecord as CodmAccount,
          conflict.remoteRecord as CodmAccount,
        );

        if (resolution === 'keep_remote' && conflict.remoteAllocations) {
          await replaceLocalAccountAllocations(
            conflict.entityId,
            conflict.remoteAllocations,
            database,
            now,
          );
        } else if (resolution === 'keep_local' && conflict.localAllocations) {
          const existingLocal = await database.accountFundingAllocations
            .where('accountId')
            .equals(conflict.entityId)
            .toArray();
          const keepIds = new Set(conflict.localAllocations.map((a) => a.id));
          for (const prev of existingLocal) {
            if (!keepIds.has(prev.id)) {
              await database.accountFundingAllocations.delete(prev.id);
            }
          }
          for (const al of conflict.localAllocations) {
            await database.accountFundingAllocations.put({
              ...al,
              syncStatus: 'pending',
              updatedAt: now,
              version: al.version + 1,
            });
          }
        }

        await database.syncConflicts.delete(conflictId);
      },
    );
    return;
  }

  if (conflict.entityType === 'expense') {
    await applyToTable(
      database.expenses,
      conflict.localRecord as Expense,
      conflict.remoteRecord as Expense,
    );
  } else if (conflict.entityType === 'income') {
    await applyToTable(
      database.otherIncomes,
      conflict.localRecord as OtherIncome,
      conflict.remoteRecord as OtherIncome,
    );
  } else if (conflict.entityType === 'loan') {
    await applyToTable(
      database.loans,
      conflict.localRecord as Loan,
      conflict.remoteRecord as Loan,
    );
  } else if (conflict.entityType === 'loan_repayment') {
    await applyToTable(
      database.loanRepayments,
      conflict.localRecord as LoanRepayment,
      conflict.remoteRecord as LoanRepayment,
    );
  }

  await database.syncConflicts.delete(conflictId);
}
