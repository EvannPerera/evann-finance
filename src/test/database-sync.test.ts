import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportBackupPayload, importBackupPayload } from '../db/backup';
import {
  EvannFinanceDB,
  clearUserDatabase,
  createAccount,
  createExpense,
  createOtherIncome,
  deleteAccount,
  deleteExpense,
  deleteOtherIncome,
  getDatabaseForUser,
  markAccountSold,
  setActiveDatabaseUser,
  undoAccountSale,
  updateAccount,
  updateExpense,
  updateOtherIncome,
} from '../db/database';
import {
  resolveSyncConflict,
  runSync,
  type RemoteDataset,
  type RemoteSyncAdapter,
} from '../lib/sync';
import type { CodmAccount, Expense } from '../types/finance';

function createMemoryAdapter(initial?: Partial<RemoteDataset>): {
  adapter: RemoteSyncAdapter;
  store: RemoteDataset;
} {
  const store: RemoteDataset = {
    accounts: [...(initial?.accounts ?? [])],
    expenses: [...(initial?.expenses ?? [])],
    otherIncomes: [...(initial?.otherIncomes ?? [])],
  };

  const upsertById = <T extends { id: string }>(arr: T[], item: T) => {
    const idx = arr.findIndex((x) => x.id === item.id);
    if (idx >= 0) {
      arr[idx] = { ...item };
    } else {
      arr.push({ ...item });
    }
  };

  const adapter: RemoteSyncAdapter = {
    async fetchAll() {
      return {
        accounts: store.accounts.map((a) => ({ ...a })),
        expenses: store.expenses.map((e) => ({ ...e })),
        otherIncomes: store.otherIncomes.map((i) => ({ ...i })),
      };
    },
    async upsertAccount(_userId, record) {
      upsertById(store.accounts, record);
    },
    async upsertExpense(_userId, record) {
      upsertById(store.expenses, record);
    },
    async upsertOtherIncome(_userId, record) {
      upsertById(store.otherIncomes, record);
    },
  };

  return { adapter, store };
}

describe('IndexedDB persistence, CRUD, backup, and sync', () => {
  let testDb: EvannFinanceDB;

  beforeEach(async () => {
    testDb = new EvannFinanceDB(`EvannFinanceTest_${Math.random().toString(36).slice(2)}`);
    await testDb.open();
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('persists account purchase, sale, edit, undo sale, and soft delete in IndexedDB', async () => {
    const acc = await createAccount(
      { remark: 'Mythic Siren', purchaseAmountMinor: 1_200_000 },
      testDb,
    );
    expect(acc.id).toBeTruthy();
    expect(acc.status).toBe('unsold');
    expect(acc.syncStatus).toBe('pending');

    const sold = await markAccountSold(
      { id: acc.id, sellingAmountMinor: 1_750_000 },
      testDb,
    );
    expect(sold.status).toBe('sold');
    expect(sold.sellingAmountMinor).toBe(1_750_000);
    expect(sold.soldAt).toBeTruthy();

    // Prevent double-selling
    await expect(
      markAccountSold({ id: acc.id, sellingAmountMinor: 1_800_000 }, testDb),
    ).rejects.toThrow(/already marked as sold/i);

    // Undo sale
    const undone = await undoAccountSale(acc.id, testDb);
    expect(undone.status).toBe('unsold');
    expect(undone.sellingAmountMinor).toBeNull();
    expect(undone.soldAt).toBeNull();

    // Edit account
    const edited = await updateAccount(
      {
        id: acc.id,
        remark: 'Mythic Siren Updated',
        purchaseAmountMinor: 1_100_000,
        purchasedAt: acc.purchasedAt,
      },
      testDb,
    );
    expect(edited.remark).toBe('Mythic Siren Updated');
    expect(edited.purchaseAmountMinor).toBe(1_100_000);

    // Soft delete preserves tombstone for sync
    await deleteAccount(acc.id, testDb);
    const stored = await testDb.accounts.get(acc.id);
    expect(stored?.deletedAt).not.toBeNull();
    expect(stored?.syncStatus).toBe('pending');
  });

  it('persists expenses and other incomes with validation and edits/deletes', async () => {
    const exp = await createExpense({ remark: 'Fuel', amountMinor: 350_000 }, testDb);
    const inc = await createOtherIncome({ remark: 'Bonus', amountMinor: 900_000 }, testDb);

    await expect(
      createExpense({ remark: 'Bad', amountMinor: -100 }, testDb),
    ).rejects.toThrow();
    await expect(
      createOtherIncome({ remark: '   ', amountMinor: 100 }, testDb),
    ).rejects.toThrow();

    const expUpdated = await updateExpense(
      {
        id: exp.id,
        remark: 'Fuel & Parking',
        amountMinor: 400_000,
        occurredAt: exp.occurredAt,
      },
      testDb,
    );
    expect(expUpdated.remark).toBe('Fuel & Parking');

    const incUpdated = await updateOtherIncome(
      {
        id: inc.id,
        remark: 'Year Bonus',
        amountMinor: 950_000,
        occurredAt: inc.occurredAt,
      },
      testDb,
    );
    expect(incUpdated.amountMinor).toBe(950_000);

    await deleteExpense(exp.id, testDb);
    await deleteOtherIncome(inc.id, testDb);

    expect((await testDb.expenses.get(exp.id))?.deletedAt).not.toBeNull();
    expect((await testDb.otherIncomes.get(inc.id))?.deletedAt).not.toBeNull();
  });

  it('exports and restores JSON backup with validation and deduplication', async () => {
    await createAccount({ remark: 'Account A', purchaseAmountMinor: 500_000 }, testDb);
    await createExpense({ remark: 'Food', amountMinor: 120_000 }, testDb);
    await createOtherIncome({ remark: 'Freelance', amountMinor: 450_000 }, testDb);

    const payload = await exportBackupPayload(testDb);
    expect(payload.accounts).toHaveLength(1);
    expect(payload.expenses).toHaveLength(1);
    expect(payload.otherIncomes).toHaveLength(1);

    // Reject invalid backup payload
    await expect(
      importBackupPayload({ app: 'WrongApp', schemaVersion: 1 }, testDb),
    ).rejects.toThrow();
    await expect(
      importBackupPayload(
        {
          ...payload,
          expenses: [{ ...payload.expenses[0], amountMinor: -50 }],
        },
        testDb,
      ),
    ).rejects.toThrow();

    // Duplicate IDs in backup are deduplicated cleanly
    const duplicatedPayload = {
      ...payload,
      expenses: [payload.expenses[0], payload.expenses[0]],
    };
    const res = await importBackupPayload(duplicatedPayload, testDb);
    expect(res).toEqual({ accounts: 1, expenses: 1, otherIncomes: 1 });
    expect(await testDb.expenses.count()).toBe(1);
  });

  it('synchronizes offline changes, prevents duplicates, preserves deletions, and flags conflicts without silent overwrite', async () => {
    // Device A creates records offline
    const acc = await createAccount(
      { remark: 'Offline Spec', purchaseAmountMinor: 1_000_000 },
      testDb,
    );
    const exp = await createExpense({ remark: 'Gym fees', amountMinor: 400_000 }, testDb);

    const { adapter, store } = createMemoryAdapter();

    // First sync pushes offline creations
    const sync1 = await runSync('user-1', adapter, testDb);
    expect(sync1.pushedCount).toBe(2);
    expect(sync1.conflictCount).toBe(0);
    expect(store.accounts).toHaveLength(1);
    expect(store.expenses).toHaveLength(1);

    // Re-running sync does NOT duplicate records
    const sync2 = await runSync('user-1', adapter, testDb);
    expect(sync2.pushedCount).toBe(0);
    expect(sync2.pulledCount).toBe(0);
    expect(store.accounts).toHaveLength(1);

    // Simulate another device modifying the expense on remote (version 2)
    const remoteExp: Expense = {
      ...store.expenses[0],
      amountMinor: 550_000,
      version: 2,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    };
    store.expenses[0] = remoteExp;

    // Meanwhile, this device also edits the same expense offline (version 2)
    await updateExpense(
      {
        id: exp.id,
        remark: 'Gym fees',
        amountMinor: 475_000,
        occurredAt: exp.occurredAt,
      },
      testDb,
    );

    // Sync detects conflict and NEVER silently overwrites!
    const sync3 = await runSync('user-1', adapter, testDb);
    expect(sync3.conflictCount).toBe(1);
    const conflicts = await testDb.syncConflicts.toArray();
    expect(conflicts).toHaveLength(1);
    expect((conflicts[0].localRecord as Expense).amountMinor).toBe(475_000);
    expect((conflicts[0].remoteRecord as Expense).amountMinor).toBe(550_000);
    expect((await testDb.expenses.get(exp.id))?.syncStatus).toBe('conflict');

    // User resolves conflict choosing local version -> bumps version & marks pending
    await resolveSyncConflict(conflicts[0].id, 'keep_local', testDb);
    expect(await testDb.syncConflicts.count()).toBe(0);

    const sync4 = await runSync('user-1', adapter, testDb);
    expect(sync4.pushedCount).toBe(1);
    expect(store.expenses[0].amountMinor).toBe(475_000);

    // Deletion tombstone is preserved locally until sync succeeds
    await deleteAccount(acc.id, testDb);
    expect((await testDb.accounts.get(acc.id))?.deletedAt).not.toBeNull();

    const sync5 = await runSync('user-1', adapter, testDb);
    expect(sync5.pushedCount).toBe(1);
    expect((store.accounts[0] as CodmAccount).deletedAt).not.toBeNull();
  });

  it('strictly isolates local IndexedDB records per user and clears synced cache on sign-out', async () => {
    const localDb = getDatabaseForUser(null);
    const userADb = getDatabaseForUser('user-A');
    const userBDb = getDatabaseForUser('user-B');

    await localDb.accounts.clear();
    await userADb.accounts.clear();
    await userBDb.accounts.clear();

    // User A creates a record in User A's isolated database
    setActiveDatabaseUser('user-A');
    const accA = await createAccount(
      { remark: 'User A Private Account', purchaseAmountMinor: 1_500_000 },
      userADb,
    );

    // Switching to signed-out local scope or User B exposes zero records from User A
    setActiveDatabaseUser(null);
    expect(await localDb.accounts.count()).toBe(0);

    setActiveDatabaseUser('user-B');
    expect(await userBDb.accounts.count()).toBe(0);

    // User B creates their own record; User A still cannot see User B's record
    await createExpense({ remark: 'User B Expense', amountMinor: 50_000 }, userBDb);
    expect(await userADb.expenses.count()).toBe(0);
    expect((await userADb.accounts.get(accA.id))?.remark).toBe('User A Private Account');

    // Clearing User A's local database leaves zero residual data
    await clearUserDatabase('user-A');
    expect(await userADb.accounts.count()).toBe(0);

    // Cleanup
    await clearUserDatabase('user-B');
    setActiveDatabaseUser(null);
  });

  it('preserves unsynchronized and conflicted records when user scope switches on sign-out', async () => {
    const userId = 'user-unsynced';
    const userDb = getDatabaseForUser(userId);
    await clearUserDatabase(userId);

    setActiveDatabaseUser(userId);
    const pendingExp = await createExpense(
      { remark: 'Offline Unsynced Fuel', amountMinor: 120_000 },
      userDb,
    );

    // Simulate conflicted record (syncStatus = 'conflict', pending count = 0)
    await userDb.expenses.put({
      ...pendingExp,
      id: 'conflict-exp-1',
      remark: 'Conflicted Record',
      syncStatus: 'conflict',
    });

    // Guard check used by signOut: must detect non-synced records and skip clearUserDatabase
    const allExpenses = await userDb.expenses.toArray();
    const hasUnsyncedOrConflict = allExpenses.some((r) => r.syncStatus !== 'synced');
    expect(hasUnsyncedOrConflict).toBe(true);

    // Switch active DB back to local-only on sign-out without clearing userDb
    setActiveDatabaseUser(null);
    expect(await getDatabaseForUser(null).expenses.count()).toBe(0);
    expect(await userDb.expenses.count()).toBe(2);

    await clearUserDatabase(userId);
  });

  it('does not re-pull synced records when remote timestamps use +00:00 offset format', async () => {
    const exp = await createExpense({ remark: 'Offset Format Check', amountMinor: 50_000 }, testDb);
    const { adapter, store } = createMemoryAdapter();

    const first = await runSync('user-offset', adapter, testDb);
    expect(first.pushedCount).toBe(1);

    // Simulate PostgreSQL +00:00 ISO format returned from Supabase
    store.expenses[0] = {
      ...store.expenses[0],
      occurredAt: store.expenses[0].occurredAt.replace(/Z$/, '+00:00'),
      updatedAt: store.expenses[0].updatedAt.replace(/Z$/, '+00:00'),
    };

    const second = await runSync('user-offset', adapter, testDb);
    expect(second.pushedCount).toBe(0);
    expect(second.pulledCount).toBe(0);
    expect(second.conflictCount).toBe(0);
    expect((await testDb.expenses.get(exp.id))?.syncStatus).toBe('synced');
  });
});
