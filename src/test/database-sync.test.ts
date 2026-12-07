import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportBackupPayload, importBackupPayload } from '../db/backup';
import {
  EvannFinanceDB,
  clearUserDatabase,
  convertRecordToOpeningBalance,
  createAccount,
  createExpense,
  createLoan,
  createLoanRepayment,
  createOpeningBalance,
  createOtherIncome,
  createResoldAccount,
  deleteAccount,
  deleteExpense,
  deleteLoan,
  deleteLoanRepayment,
  deleteOpeningBalance,
  deleteOtherIncome,
  executeAccountTrade,
  getDatabaseForUser,
  markAccountSold,
  reverseOpeningBalanceConversion,
  setActiveDatabaseUser,
  undoAccountSale,
  undoAccountTrade,
  updateAccount,
  updateAccountTradeMetadata,
  updateExpense,
  updateLoan,
  updateLoanRepayment,
  updateOpeningBalance,
  updateOtherIncome,
} from '../db/database';
import { computeTradeFinancials } from '../lib/calculations';
import {
  resolveSyncConflict,
  runSync,
  type RemoteDataset,
  type RemoteSyncAdapter,
} from '../lib/sync';
import type {
  AccountFundingAllocation,
  AccountTrade,
  CodmAccount,
  Expense,
  OpeningBalance,
  OtherIncome,
} from '../types/finance';

function createMemoryAdapter(initial?: Partial<RemoteDataset>): {
  adapter: RemoteSyncAdapter;
  store: RemoteDataset;
  pushOrder: string[];
} {
  const store: RemoteDataset = {
    accounts: [...(initial?.accounts ?? [])],
    expenses: [...(initial?.expenses ?? [])],
    otherIncomes: [...(initial?.otherIncomes ?? [])],
    openingBalances: [...(initial?.openingBalances ?? [])],
    loans: [...(initial?.loans ?? [])],
    loanRepayments: [...(initial?.loanRepayments ?? [])],
    accountFundingAllocations: [...(initial?.accountFundingAllocations ?? [])],
    accountTrades: [...(initial?.accountTrades ?? [])],
  };
  const pushOrder: string[] = [];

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
        openingBalances: (store.openingBalances ?? []).map((o) => ({ ...o })),
        loans: store.loans.map((l) => ({ ...l })),
        loanRepayments: store.loanRepayments.map((r) => ({ ...r })),
        accountFundingAllocations: store.accountFundingAllocations.map((al) => ({ ...al })),
        accountTrades: (store.accountTrades ?? []).map((t) => ({ ...t })),
      };
    },
    async upsertAccountWithAllocations(_userId, record, activeAllocations) {
      pushOrder.push(
        `accountBundle:${record.id}:${record.deletedAt ? 'del' : 'put'}:${activeAllocations.length}`,
      );
      const existingAcc = store.accounts.find((a) => a.id === record.id);
      if (existingAcc && record.serverVersion !== existingAcc.version) {
        throw new Error(
          `Concurrency conflict: account ${record.id} modified remotely.`,
        );
      }
      const nextVersion = existingAcc
        ? Math.max(record.version, existingAcc.version + 1)
        : Math.max(1, record.version);
      upsertById(store.accounts, { ...record, version: nextVersion });

      // Replace allocations atomically for this account
      const desiredLoanIds = new Set(activeAllocations.map((a) => a.loanId));
      store.accountFundingAllocations = store.accountFundingAllocations.map((prev) =>
        prev.accountId === record.id &&
          !prev.deletedAt &&
          (record.deletedAt !== null || !desiredLoanIds.has(prev.loanId))
          ? { ...prev, deletedAt: record.updatedAt, version: prev.version + 1 }
          : prev,
      );
      if (record.deletedAt === null) {
        for (const al of activeAllocations) {
          upsertById(store.accountFundingAllocations, { ...al });
        }
      }
      return nextVersion;
    },
    async upsertExpense(_userId, record) {
      pushOrder.push(`expense:${record.id}`);
      upsertById(store.expenses, record);
    },
    async upsertOtherIncome(_userId, record) {
      pushOrder.push(`income:${record.id}`);
      upsertById(store.otherIncomes, record);
    },
    async upsertLoan(_userId, record) {
      pushOrder.push(`loan:${record.id}:${record.deletedAt ? 'del' : 'put'}`);
      const existing = store.loans.find((l) => l.id === record.id);
      const nextVersion = existing
        ? Math.max(record.version, existing.version + 1)
        : Math.max(1, record.version);
      upsertById(store.loans, { ...record, version: nextVersion });
      return nextVersion;
    },
    async upsertLoanRepayment(_userId, record) {
      pushOrder.push(`repayment:${record.id}:${record.deletedAt ? 'del' : 'put'}`);
      const existing = store.loanRepayments.find((r) => r.id === record.id);
      if (existing && existing.loanId !== record.loanId) {
        throw new Error('Loan repayment parent loan reference cannot be reassigned.');
      }
      const unused = record.unusedBorrowedMinor ?? 0;
      const other = record.otherFundsMinor ?? record.amountMinor - unused;
      if (unused < 0 || other < 0 || unused + other !== record.amountMinor) {
        throw new Error('Repayment funding split must equal repayment amount.');
      }
      if (!record.deletedAt) {
        const loan = store.loans.find((l) => l.id === record.loanId);
        if (loan) {
          const allocated = store.accountFundingAllocations
            .filter((a) => !a.deletedAt && a.loanId === record.loanId)
            .reduce((s, a) => s + a.amountMinor, 0);
          const otherUnused = store.loanRepayments
            .filter((r) => !r.deletedAt && r.loanId === record.loanId && r.id !== record.id)
            .reduce((s, r) => s + (r.unusedBorrowedMinor ?? 0), 0);
          if (allocated + otherUnused + unused > loan.principalAmountMinor) {
            throw new Error('Unused borrowed funds repayment exceeds remaining unused loan funds.');
          }
        }
      }
      const nextVersion = existing
        ? Math.max(record.version, existing.version + 1)
        : Math.max(1, record.version);
      upsertById(store.loanRepayments, { ...record, version: nextVersion });
      return nextVersion;
    },
    async executeAccountTrade(_userId, { trade, outgoingAccount, incomingAccount, extraAllocations }) {
      pushOrder.push(`trade:${trade.id}:exec`);
      const existingOp = (store.accountTrades ?? []).find(
        (t) => t.operationId === trade.operationId,
      );
      if (existingOp) {
        const expectedCashR = trade.tradeMode === 'receive_cash' ? trade.cashReceivedMinor : 0;
        const expectedCashP = trade.tradeMode === 'pay_cash' ? trade.cashPaidMinor : 0;
        if (
          existingOp.outgoingAccountId !== trade.outgoingAccountId ||
          existingOp.incomingAccountId !== trade.incomingAccountId ||
          existingOp.tradeMode !== trade.tradeMode ||
          existingOp.cashReceivedMinor !== expectedCashR ||
          existingOp.cashPaidMinor !== expectedCashP
        ) {
          throw new Error(
            `Idempotency conflict: operation_id ${trade.operationId} was already committed with a different payload.`,
          );
        }
        const out = store.accounts.find((a) => a.id === existingOp.outgoingAccountId)!;
        const inc = store.accounts.find((a) => a.id === existingOp.incomingAccountId)!;
        const allocs = store.accountFundingAllocations.filter(
          (al) => !al.deletedAt && al.tradeId === existingOp.id,
        );
        return {
          reconciled: true,
          alreadyApplied: true,
          trade: { ...existingOp },
          outgoingAccount: { ...out },
          incomingAccount: { ...inc },
          allocations: allocs.map((a) => ({ ...a })),
        };
      }

      const srvOut = store.accounts.find((a) => a.id === outgoingAccount.id);
      if (!srvOut || srvOut.deletedAt || srvOut.status !== 'unsold') {
        throw new Error('Outgoing account is no longer available for trading.');
      }
      if (srvOut.version !== outgoingAccount.serverVersion) {
        throw new Error(`Concurrency conflict: outgoing account ${srvOut.id} modified remotely.`);
      }

      const fin = computeTradeFinancials({
        outgoingCarryingCostMinor: srvOut.purchaseAmountMinor,
        outgoingBorrowedMinor: srvOut.carryingBorrowedMinor ?? 0,
        cashReceivedMinor: trade.cashReceivedMinor,
        cashPaidMinor: trade.cashPaidMinor,
        extraBorrowedMinor: extraAllocations.reduce((s, a) => s + a.amountMinor, 0),
      });

      const chainId = srvOut.tradeChainId ?? trade.chainId;
      const committedOut: CodmAccount = {
        ...srvOut,
        status: 'traded',
        tradedAt: trade.tradedAt,
        tradeChainId: chainId,
        version: srvOut.version + 1,
      };
      const committedIn: CodmAccount = {
        ...incomingAccount,
        tradeType: 'trade_in',
        fundingSource: fin.nextFundingSource,
        purchaseAmountMinor: fin.incomingCarryingCostMinor,
        purchasedAt: trade.tradedAt,
        status: 'unsold',
        sellingAmountMinor: null,
        soldAt: null,
        tradedAt: null,
        tradeChainId: chainId,
        sourceTradeId: trade.id,
        carryingBorrowedMinor: fin.nextBorrowedMinor,
        version: 1,
      };
      const committedTrade: AccountTrade = {
        ...trade,
        chainId,
        outgoingCarryingCostMinor: srvOut.purchaseAmountMinor,
        incomingCarryingCostMinor: fin.incomingCarryingCostMinor,
        realizedProfitMinor: fin.realizedProfitMinor,
        version: 1,
      };
      const committedAllocs: AccountFundingAllocation[] = extraAllocations.map((al) => ({
        ...al,
        accountId: committedIn.id,
        tradeId: committedTrade.id,
        version: 1,
      }));

      upsertById(store.accounts, committedOut);
      upsertById(store.accounts, committedIn);
      store.accountTrades = store.accountTrades ?? [];
      upsertById(store.accountTrades, committedTrade);
      for (const al of committedAllocs) {
        upsertById(store.accountFundingAllocations, al);
      }

      return {
        reconciled: false,
        alreadyApplied: false,
        trade: { ...committedTrade },
        outgoingAccount: { ...committedOut },
        incomingAccount: { ...committedIn },
        allocations: committedAllocs.map((a) => ({ ...a })),
      };
    },
    async undoAccountTrade(_userId, { trade, outgoingAccount, incomingAccount }) {
      pushOrder.push(`trade:${trade.id}:undo`);
      store.accountTrades = store.accountTrades ?? [];
      const srvTrade = store.accountTrades.find((t) => t.id === trade.id);
      if (!srvTrade) throw new Error('Trade not found.');
      if (srvTrade.deletedAt) {
        return {
          alreadyUndone: true,
          trade: { ...srvTrade },
          outgoingAccount: { ...store.accounts.find((a) => a.id === srvTrade.outgoingAccountId)! },
          incomingAccount: { ...store.accounts.find((a) => a.id === srvTrade.incomingAccountId)! },
        };
      }
      const srvOut = store.accounts.find((a) => a.id === outgoingAccount.id)!;
      const srvIn = store.accounts.find((a) => a.id === incomingAccount.id)!;
      if (srvIn.status !== 'unsold') {
        throw new Error('Cannot undo trade because incoming account is sold or traded further.');
      }

      const undoneAt = trade.deletedAt ?? new Date().toISOString();
      const nextTrade: AccountTrade = {
        ...srvTrade,
        deletedAt: undoneAt,
        updatedAt: undoneAt,
        version: srvTrade.version + 1,
      };
      const nextIn: CodmAccount = {
        ...srvIn,
        deletedAt: undoneAt,
        updatedAt: undoneAt,
        version: srvIn.version + 1,
      };
      const nextOut: CodmAccount = {
        ...srvOut,
        status: 'unsold',
        tradedAt: null,
        tradeChainId: (srvOut.tradeType ?? 'purchased') === 'purchased' ? null : srvOut.tradeChainId,
        updatedAt: undoneAt,
        version: srvOut.version + 1,
      };
      store.accountFundingAllocations = store.accountFundingAllocations.map((al) =>
        al.tradeId === srvTrade.id && !al.deletedAt
          ? { ...al, deletedAt: undoneAt, updatedAt: undoneAt, version: al.version + 1 }
          : al,
      );
      upsertById(store.accountTrades, nextTrade);
      upsertById(store.accounts, nextIn);
      upsertById(store.accounts, nextOut);
      return {
        alreadyUndone: false,
        trade: { ...nextTrade },
        outgoingAccount: { ...nextOut },
        incomingAccount: { ...nextIn },
      };
    },
    async updateAccountTradeMetadata(_userId, { trade }) {
      pushOrder.push(`trade:${trade.id}:meta`);
      store.accountTrades = store.accountTrades ?? [];
      const srvTrade = store.accountTrades.find((t) => t.id === trade.id)!;
      const srvIn = store.accounts.find((a) => a.id === srvTrade.incomingAccountId)!;
      const nextTrade: AccountTrade = {
        ...srvTrade,
        notes: trade.notes,
        estimatedIncomingValueMinor: trade.estimatedIncomingValueMinor,
        updatedAt: trade.updatedAt,
        version: srvTrade.version + 1,
      };
      const nextIn: CodmAccount = {
        ...srvIn,
        estimatedValueMinor: trade.estimatedIncomingValueMinor,
        updatedAt: trade.updatedAt,
        version: srvIn.version + 1,
      };
      upsertById(store.accountTrades, nextTrade);
      upsertById(store.accounts, nextIn);
      return { trade: { ...nextTrade }, incomingAccount: { ...nextIn } };
    },
    async upsertOpeningBalance(_userId, record) {
      pushOrder.push(`opening_balance:${record.id}:upsert`);
      store.openingBalances = store.openingBalances ?? [];
      const existingByOp = store.openingBalances.find(
        (o) => o.operationId === record.operationId,
      );
      if (existingByOp) {
        if (existingByOp.deletedAt) throw new Error('Opening balance operation already deleted.');
        return { ...existingByOp, syncStatus: 'synced', serverVersion: existingByOp.version };
      }
      const existing = store.openingBalances.find((o) => o.id === record.id);
      if (existing) {
        if (record.serverVersion !== existing.version) {
          throw new Error(`Concurrency conflict: opening balance expected v${record.serverVersion}, server at v${existing.version}.`);
        }
        const next: OpeningBalance = {
          ...existing,
          amountMinor: record.amountMinor,
          effectiveAt: record.effectiveAt,
          remark: record.remark,
          operationId: record.operationId,
          updatedAt: record.updatedAt,
          version: existing.version + 1,
          syncStatus: 'synced',
          serverVersion: existing.version + 1,
        };
        upsertById(store.openingBalances, next);
        return { ...next };
      }
      const otherActive = store.openingBalances.find((o) => !o.deletedAt);
      if (otherActive) {
        throw new Error('Opening balance conflict: an active opening balance already exists.');
      }
      const created: OpeningBalance = {
        ...record,
        version: 1,
        syncStatus: 'synced',
        serverVersion: 1,
      };
      upsertById(store.openingBalances, created);
      return { ...created };
    },
    async convertToOpeningBalance(_userId, { openingBalance, sourceRecord }) {
      pushOrder.push(`opening_balance:${openingBalance.id}:convert`);
      store.openingBalances = store.openingBalances ?? [];
      const existingByOp = store.openingBalances.find(
        (o) => o.operationId === openingBalance.operationId,
      );
      if (existingByOp) {
        const srvSrc =
          openingBalance.convertedFromType === 'income'
            ? store.otherIncomes.find((i) => i.id === openingBalance.convertedFromId)
            : store.expenses.find((e) => e.id === openingBalance.convertedFromId);
        return {
          openingBalance: { ...existingByOp, syncStatus: 'synced', serverVersion: existingByOp.version },
          sourceRecord: srvSrc ? { ...srvSrc } : undefined,
        };
      }
      if (store.openingBalances.some((o) => !o.deletedAt)) {
        throw new Error('Opening balance conflict: an active opening balance already exists.');
      }
      const now = openingBalance.updatedAt;
      let committedSource: OtherIncome | Expense | undefined;
      if (openingBalance.convertedFromType === 'income') {
        const srvInc = store.otherIncomes.find((i) => i.id === openingBalance.convertedFromId);
        if (!srvInc) {
          if (!sourceRecord) throw new Error('Source income record not found on server.');
          committedSource = {
            ...(sourceRecord as OtherIncome),
            deletedAt: now,
            updatedAt: now,
            version: 2,
            syncStatus: 'synced',
            serverVersion: 2,
          };
          upsertById(store.otherIncomes, committedSource);
        } else {
          if (srvInc.deletedAt) throw new Error('Source income record is already deleted or converted.');
          if ((sourceRecord?.serverVersion ?? null) !== srvInc.version) {
            throw new Error(`Concurrency conflict: source income expected v${sourceRecord?.serverVersion}, server at v${srvInc.version}.`);
          }
          committedSource = {
            ...srvInc,
            deletedAt: now,
            updatedAt: now,
            version: srvInc.version + 1,
            syncStatus: 'synced',
            serverVersion: srvInc.version + 1,
          };
          upsertById(store.otherIncomes, committedSource);
        }
      } else {
        const srvExp = store.expenses.find((e) => e.id === openingBalance.convertedFromId);
        if (!srvExp) {
          if (!sourceRecord) throw new Error('Source expense record not found on server.');
          committedSource = {
            ...(sourceRecord as Expense),
            deletedAt: now,
            updatedAt: now,
            version: 2,
            syncStatus: 'synced',
            serverVersion: 2,
          };
          upsertById(store.expenses, committedSource);
        } else {
          if (srvExp.deletedAt) throw new Error('Source expense record is already deleted or converted.');
          if ((sourceRecord?.serverVersion ?? null) !== srvExp.version) {
            throw new Error(`Concurrency conflict: source expense expected v${sourceRecord?.serverVersion}, server at v${srvExp.version}.`);
          }
          committedSource = {
            ...srvExp,
            deletedAt: now,
            updatedAt: now,
            version: srvExp.version + 1,
            syncStatus: 'synced',
            serverVersion: srvExp.version + 1,
          };
          upsertById(store.expenses, committedSource);
        }
      }
      const created: OpeningBalance = {
        ...openingBalance,
        version: 1,
        syncStatus: 'synced',
        serverVersion: 1,
      };
      upsertById(store.openingBalances, created);
      return { openingBalance: { ...created }, sourceRecord: committedSource };
    },
    async deleteOpeningBalance(_userId, record) {
      pushOrder.push(`opening_balance:${record.id}:delete`);
      store.openingBalances = store.openingBalances ?? [];
      const existing = store.openingBalances.find((o) => o.id === record.id);
      if (!existing) throw new Error('Opening balance not found.');
      if (existing.deletedAt) {
        if (existing.operationId === record.operationId && !existing.conversionReversedAt) {
          return { ...existing, syncStatus: 'synced', serverVersion: existing.version };
        }
        throw new Error(`Concurrency conflict: expected v${record.serverVersion}, server at v${existing.version}.`);
      }
      if (record.serverVersion !== existing.version) {
        throw new Error(`Concurrency conflict: expected v${record.serverVersion}, server at v${existing.version}.`);
      }
      const deleted: OpeningBalance = {
        ...existing,
        deletedAt: record.deletedAt,
        updatedAt: record.updatedAt,
        operationId: record.operationId,
        version: existing.version + 1,
        syncStatus: 'synced',
        serverVersion: existing.version + 1,
      };
      upsertById(store.openingBalances, deleted);
      return { ...deleted };
    },
    async reverseOpeningBalanceConversion(_userId, { openingBalance }) {
      pushOrder.push(`opening_balance:${openingBalance.id}:reverse`);
      store.openingBalances = store.openingBalances ?? [];
      const existing = store.openingBalances.find((o) => o.id === openingBalance.id);
      if (!existing) throw new Error('Opening balance not found on server.');
      if (existing.deletedAt) {
        if (existing.conversionReversedAt && existing.operationId === openingBalance.operationId) {
          const srvSrc =
            existing.convertedFromType === 'income'
              ? store.otherIncomes.find((i) => i.id === existing.convertedFromId)
              : store.expenses.find((e) => e.id === existing.convertedFromId);
          return {
            openingBalance: { ...existing, syncStatus: 'synced', serverVersion: existing.version },
            sourceRecord: srvSrc ? { ...srvSrc } : undefined,
          };
        }
        if (existing.conversionReversedAt) {
          throw new Error(`Opening balance conversion has already been reversed (server at v${existing.version}).`);
        }
        throw new Error('Opening balance was permanently deleted and cannot be reversed.');
      }
      if (openingBalance.serverVersion !== existing.version) {
        throw new Error(`Concurrency conflict: expected v${openingBalance.serverVersion}, server at v${existing.version}.`);
      }
      const revAt = openingBalance.conversionReversedAt ?? openingBalance.deletedAt ?? new Date().toISOString();
      const reversedOb: OpeningBalance = {
        ...existing,
        operationId: openingBalance.operationId,
        deletedAt: revAt,
        conversionReversedAt: revAt,
        updatedAt: revAt,
        version: existing.version + 1,
        syncStatus: 'synced',
        serverVersion: existing.version + 1,
      };
      let restoredSrc: OtherIncome | Expense | undefined;
      if (existing.convertedFromType === 'income') {
        const srv = store.otherIncomes.find((i) => i.id === existing.convertedFromId)!;
        restoredSrc = {
          ...srv,
          deletedAt: null,
          updatedAt: revAt,
          version: srv.version + 1,
          syncStatus: 'synced',
          serverVersion: srv.version + 1,
        };
        upsertById(store.otherIncomes, restoredSrc);
      } else {
        const srv = store.expenses.find((e) => e.id === existing.convertedFromId)!;
        restoredSrc = {
          ...srv,
          deletedAt: null,
          updatedAt: revAt,
          version: srv.version + 1,
          syncStatus: 'synced',
          serverVersion: srv.version + 1,
        };
        upsertById(store.expenses, restoredSrc);
      }
      upsertById(store.openingBalances, reversedOb);
      return { openingBalance: { ...reversedOb }, sourceRecord: restoredSrc };
    },
  };

  return { adapter, store, pushOrder };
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
    expect(res).toEqual({
      accounts: 1,
      expenses: 1,
      otherIncomes: 1,
      openingBalances: 0,
      loans: 0,
      loanRepayments: 0,
      accountFundingAllocations: 0,
      accountTrades: 0,
    });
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

  it('creates, edits, deletes, syncs resold accounts, blocks Undo Sale on resold records, and imports v1 backups seamlessly', async () => {
    const resold = await createResoldAccount(
      {
        remark: 'Resold Mythic DLQ',
        supplierCostMinor: 4_000_000,
        sellingPriceMinor: 5_500_000,
      },
      testDb,
    );

    expect(resold.tradeType).toBe('resold');
    expect(resold.status).toBe('sold');
    expect(resold.purchaseAmountMinor).toBe(4_000_000);
    expect(resold.sellingAmountMinor).toBe(5_500_000);

    // Undo Sale must be forbidden for reselling records
    await expect(undoAccountSale(resold.id, testDb)).rejects.toThrow(
      /cannot undo sale on a reselling record/i,
    );

    // Edit resold record preserves tradeType and updates both timestamps cleanly
    const edited = await updateAccount(
      {
        id: resold.id,
        remark: 'Resold Mythic DLQ v2',
        purchaseAmountMinor: 4_200_000,
        purchasedAt: resold.purchasedAt,
        sellingAmountMinor: 5_800_000,
      },
      testDb,
    );
    expect(edited.tradeType).toBe('resold');
    expect(edited.status).toBe('sold');
    expect(edited.sellingAmountMinor).toBe(5_800_000);

    // Sync resold record
    const { adapter, store } = createMemoryAdapter();
    const syncRes = await runSync('user-resell', adapter, testDb);
    expect(syncRes.pushedCount).toBe(1);
    expect(store.accounts[0].tradeType).toBe('resold');

    // Export v5 backup and verify backwards-compatible import of v1 backup
    const v3Payload = await exportBackupPayload(testDb);
    expect(v3Payload.schemaVersion).toBe(5);
    expect(v3Payload.accounts[0].tradeType).toBe('resold');
    expect(v3Payload.accounts[0].fundingSource).toBe('personal');

    // Backward-compatible import of legacy v1 backup (without tradeType)
    const legacyV1Backup = {
      app: 'EvannFinance',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      currency: 'LKR',
      accounts: [
        {
          id: 'legacy-acc-1',
          remark: 'Legacy Purchased Account',
          purchaseAmountMinor: 900_000,
          purchasedAt: new Date().toISOString(),
          status: 'unsold',
          sellingAmountMinor: null,
          soldAt: null,
        },
      ],
      expenses: [],
      otherIncomes: [],
    };
    const imported = await importBackupPayload(legacyV1Backup, testDb);
    expect(imported.accounts).toBe(1);
    const restoredLegacy = await testDb.accounts.get('legacy-acc-1');
    expect(restoredLegacy?.tradeType).toBe('purchased');
  });

  it('upgrades IndexedDB v1 records to v2 without data loss and backfills tradeType=purchased', async () => {
    const dbName = `EvannUpgradeTest_${Math.random().toString(36).slice(2)}`;
    const legacyDb = new Dexie(dbName);
    legacyDb.version(1).stores({
      accounts: 'id, status, purchasedAt, soldAt, updatedAt, deletedAt, syncStatus',
      expenses: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
      otherIncomes: 'id, occurredAt, updatedAt, deletedAt, syncStatus',
      syncConflicts: 'id, entityType, entityId, detectedAt',
      settings: 'key',
    });
    await legacyDb.open();
    await legacyDb.table('accounts').add({
      id: 'v1-acc',
      remark: 'Existing V1 Account',
      purchaseAmountMinor: 1_000_000,
      purchasedAt: new Date().toISOString(),
      status: 'unsold',
      sellingAmountMinor: null,
      soldAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      version: 1,
      syncStatus: 'synced',
      lastSyncedAt: null,
      serverVersion: 1,
    });
    legacyDb.close();

    const upgradedDb = new EvannFinanceDB(dbName);
    await upgradedDb.open();
    const migrated = await upgradedDb.accounts.get('v1-acc');
    expect(migrated).toBeDefined();
    expect(migrated?.remark).toBe('Existing V1 Account');
    expect(migrated?.tradeType).toBe('purchased');
    expect(migrated?.fundingSource).toBe('personal');
    await upgradedDb.delete();
  });

  it('self-heals local synced account misclassified by an older client upon sync', async () => {
    const now = new Date().toISOString();
    const remoteResold: CodmAccount = {
      id: 'resold-healed-1',
      tradeType: 'resold',
      fundingSource: 'personal',
      remark: 'Resold Account',
      purchaseAmountMinor: 4_000_000,
      purchasedAt: now,
      status: 'sold',
      sellingAmountMinor: 5_500_000,
      soldAt: now,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      version: 1,
      syncStatus: 'synced',
      lastSyncedAt: now,
      serverVersion: 1,
    };

    // Simulate older v1.0.1 client having cached the same version locally as 'purchased'
    await testDb.accounts.put({
      ...remoteResold,
      tradeType: 'purchased',
    });

    const { adapter } = createMemoryAdapter({ accounts: [remoteResold] });
    const res = await runSync('user-heal', adapter, testDb);
    expect(res.pulledCount).toBe(1);
    expect((await testDb.accounts.get('resold-healed-1'))?.tradeType).toBe('resold');
  });

  it('preserves local pending data without silent loss or blocking other records when remote rejects an outdated write', async () => {
    const resold = await createResoldAccount(
      {
        remark: 'Rejected Resold Write',
        supplierCostMinor: 3_000_000,
        sellingPriceMinor: 4_000_000,
      },
      testDb,
    );
    const exp = await createExpense({ remark: 'Valid Expense', amountMinor: 100_000 }, testDb);

    const { adapter, store } = createMemoryAdapter();
    const rejectingAdapter: RemoteSyncAdapter = {
      ...adapter,
      async upsertAccountWithAllocations() {
        throw new Error('Outdated app version cannot modify reselling records.');
      },
    };

    await expect(runSync('user-reject', rejectingAdapter, testDb)).rejects.toThrow(
      /Outdated app version/i,
    );

    // Local resold record is preserved intact (no silent data loss) and unaffected expense still synced
    expect((await testDb.accounts.get(resold.id))?.syncStatus).toBe('pending');
    expect((await testDb.expenses.get(exp.id))?.syncStatus).toBe('synced');
    expect(store.expenses).toHaveLength(1);
  });

  it('manages interest-free loans, partial/full repayments, excessive repayment rejection, and reference-safe deletion', async () => {
    const loan = await createLoan(
      {
        lenderName: 'Kasun',
        principalAmountMinor: 5_000_000, // 50,000 LKR
        remark: 'Stock float',
        dueDate: '2026-12-31',
      },
      testDb,
    );
    expect(loan.principalAmountMinor).toBe(5_000_000);
    expect(loan.dueDate).toBe('2026-12-31');

    // Invalid loan / repayment rejections
    await expect(
      createLoan({ lenderName: '   ', principalAmountMinor: 100_000 }, testDb),
    ).rejects.toThrow();
    await expect(
      createLoanRepayment({ loanId: loan.id, amountMinor: 0 }, testDb),
    ).rejects.toThrow();
    await expect(
      createLoanRepayment({ loanId: loan.id, amountMinor: 6_000_000 }, testDb),
    ).rejects.toThrow(/exceeds/i);

    // Partial repayment
    const rep1 = await createLoanRepayment(
      { loanId: loan.id, amountMinor: 2_000_000, remark: 'Part 1' },
      testDb,
    );

    // Reject principal shrink below repaid amount
    await expect(
      updateLoan(
        {
          id: loan.id,
          lenderName: 'Kasun',
          principalAmountMinor: 1_500_000,
          borrowedAt: loan.borrowedAt,
        },
        testDb,
      ),
    ).rejects.toThrow(/less than total repayments/i);

    // Second repayment exceeds remaining 30,000 -> rejected
    await expect(
      createLoanRepayment({ loanId: loan.id, amountMinor: 3_500_000 }, testDb),
    ).rejects.toThrow(/exceeds/i);

    // Deleting loan while active repayment exists is blocked
    await expect(deleteLoan(loan.id, testDb)).rejects.toThrow(/Cannot delete/i);

    // Remaining exact 30,000 repayment marks loan effectively Paid; further repayment rejected
    const rep2 = await createLoanRepayment(
      { loanId: loan.id, amountMinor: 3_000_000 },
      testDb,
    );
    await expect(
      createLoanRepayment({ loanId: loan.id, amountMinor: 100 }, testDb),
    ).rejects.toThrow(/already fully repaid/i);

    // Edit repayment within bounds
    await updateLoanRepayment(
      {
        id: rep2.id,
        amountMinor: 2_500_000,
        remark: 'Adjusted Part 2',
        repaidAt: rep2.repaidAt,
      },
      testDb,
    );

    // Deleting both repayments allows clean loan deletion
    await deleteLoanRepayment(rep1.id, testDb);
    await deleteLoanRepayment(rep2.id, testDb);
    await deleteLoan(loan.id, testDb);
    expect((await testDb.loans.get(loan.id))?.deletedAt).not.toBeNull();
  });

  it('supports multiple loans per purchase, single loan across purchases, rejects excessive funding, and blocks older backups overwriting loans', async () => {
    const loanA = await createLoan(
      { lenderName: 'Lender A', principalAmountMinor: 3_000_000 },
      testDb,
    );
    const loanB = await createLoan(
      { lenderName: 'Lender B', principalAmountMinor: 4_000_000 },
      testDb,
    );

    // Multi-loan mixed funding: 30k from A + 20k from B + 10k personal = 60k purchase
    const acc1 = await createAccount(
      {
        remark: 'Mixed Dual-Loan Account',
        purchaseAmountMinor: 6_000_000,
        fundingSource: 'mixed',
        fundingAllocations: [
          { loanId: loanA.id, amountMinor: 3_000_000 },
          { loanId: loanB.id, amountMinor: 2_000_000 },
        ],
      },
      testDb,
    );
    expect(acc1.fundingSource).toBe('mixed');

    // Selling acc1 or repaying part of loanB NEVER restores capacity on loanA (0 left),
    // AND returning unused borrowed funds on loanB reduces remaining unused funds cleanly!
    await markAccountSold({ id: acc1.id, sellingAmountMinor: 8_000_000 }, testDb);
    // Repay 30k out of 40k on loanB (split: 10k unused borrowed + 20k other funds -> 10k unused left!)
    await createLoanRepayment(
      { loanId: loanB.id, amountMinor: 3_000_000, unusedBorrowedMinor: 1_000_000 },
      testDb,
    );

    await expect(
      createAccount(
        {
          remark: 'Overallocated From A',
          purchaseAmountMinor: 1_000_000,
          fundingSource: 'borrowed',
          fundingAllocations: [{ loanId: loanA.id, amountMinor: 100_000 }],
        },
        testDb,
      ),
    ).rejects.toThrow(/exceeds remaining unused borrowing funds/i);

    // Trying to allocate the old unallocated 20k from loanB after returning 10k unused MUST fail because only 10k remains!
    await expect(
      createAccount(
        {
          remark: 'Attempt Using Repaid Unused Funds',
          purchaseAmountMinor: 2_000_000,
          fundingSource: 'borrowed',
          fundingAllocations: [{ loanId: loanB.id, amountMinor: 2_000_000 }],
        },
        testDb,
      ),
    ).rejects.toThrow(/exceeds remaining unused borrowing funds/i);

    // The actually un-repaid 10k on loanB CAN fund a second full borrowed purchase!
    const acc2 = await createAccount(
      {
        remark: 'Second Purchase From Loan B Remaining',
        purchaseAmountMinor: 1_000_000,
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loanB.id, amountMinor: 1_000_000 }],
      },
      testDb,
    );
    expect(acc2.fundingSource).toBe('borrowed');

    // Deleting loanB blocked while funding allocations reference it
    await expect(deleteLoan(loanB.id, testDb)).rejects.toThrow(/Cannot delete/i);

    // v5 Backup preserves everything, while v1/v2 backup import MUST be rejected while loans exist
    const v3Backup = await exportBackupPayload(testDb);
    expect(v3Backup.schemaVersion).toBe(5);
    expect(v3Backup.loans).toHaveLength(2);
    expect(v3Backup.loanRepayments).toHaveLength(1);
    expect(v3Backup.accountFundingAllocations).toHaveLength(3);

    const oldV2Backup = {
      app: 'EvannFinance',
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      currency: 'LKR',
      accounts: [],
      expenses: [],
      otherIncomes: [],
    };
    await expect(importBackupPayload(oldV2Backup, testDb)).rejects.toThrow(
      /older backup \(v1\/v2\)/i,
    );

    // Deleting acc2 cascades soft-delete to its allocation cleanly
    await deleteAccount(acc2.id, testDb);
    const activeAllocsForAcc2 = (
      await testDb.accountFundingAllocations.where('accountId').equals(acc2.id).toArray()
    ).filter((a) => !a.deletedAt);
    expect(activeAllocsForAcc2).toHaveLength(0);

    // Restore full v3 backup
    const restored = await importBackupPayload(v3Backup, testDb);
    expect(restored.loans).toBe(2);
    expect(restored.accountFundingAllocations).toBe(3);
  });

  it('enforces chronological dates across loans, repayments, funded purchases, and backups', async () => {
    const tBorrowed = new Date('2026-08-10T10:00:00.000Z').toISOString();
    const tBefore = new Date('2026-08-09T10:00:00.000Z').toISOString();
    const tAfter = new Date('2026-08-12T10:00:00.000Z').toISOString();

    const loan = await createLoan(
      { lenderName: 'Chrono Lender', principalAmountMinor: 5_000_000, borrowedAt: tBorrowed },
      testDb,
    );

    // Repayment preceding borrowedAt -> rejected
    await expect(
      createLoanRepayment(
        { loanId: loan.id, amountMinor: 1_000_000, repaidAt: tBefore },
        testDb,
      ),
    ).rejects.toThrow(/cannot precede the loan borrowed date/i);

    // Purchase using loan preceding borrowedAt -> rejected
    await expect(
      createAccount(
        {
          remark: 'Backdated Mixed Account',
          purchaseAmountMinor: 2_000_000,
          purchasedAt: tBefore,
          fundingSource: 'borrowed',
          fundingAllocations: [{ loanId: loan.id, amountMinor: 2_000_000 }],
        },
        testDb,
      ),
    ).rejects.toThrow(/cannot precede the borrowed date/i);

    const validAcc = await createAccount(
      {
        remark: 'Valid Funded Account',
        purchaseAmountMinor: 2_000_000,
        purchasedAt: tBorrowed,
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 2_000_000 }],
      },
      testDb,
    );
    await createLoanRepayment(
      { loanId: loan.id, amountMinor: 1_000_000, repaidAt: tBorrowed },
      testDb,
    );

    // Moving loan borrowedAt AFTER funded purchase or repayment -> rejected
    await expect(
      updateLoan(
        {
          id: loan.id,
          lenderName: loan.lenderName,
          principalAmountMinor: loan.principalAmountMinor,
          borrowedAt: tAfter,
        },
        testDb,
      ),
    ).rejects.toThrow(/cannot be moved after/i);

    // Moving funded account purchase date BEFORE loan borrowedAt -> rejected
    await expect(
      updateAccount(
        {
          id: validAcc.id,
          remark: validAcc.remark,
          purchaseAmountMinor: validAcc.purchaseAmountMinor,
          purchasedAt: tBefore,
        },
        testDb,
      ),
    ).rejects.toThrow(/cannot precede the borrowed date/i);

    // Tampered backup with mismatched fundingSource vs allocations -> rejected
    const badBackup = await exportBackupPayload(testDb);
    badBackup.accounts[0] = { ...badBackup.accounts[0], fundingSource: 'personal' };
    await expect(importBackupPayload(badBackup, testDb)).rejects.toThrow(
      /Personal account.*cannot have loan allocations/i,
    );
  });

  it('synchronizes account bundles atomically, releases capacity first, and recovers safely from atomic rejection or conflicts', async () => {
    const loan = await createLoan(
      { lenderName: 'Sync Lender', principalAmountMinor: 5_000_000 },
      testDb,
    );
    const acc = await createAccount(
      {
        remark: 'Sync Mixed Account',
        purchaseAmountMinor: 6_000_000,
        fundingSource: 'mixed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 4_000_000 }],
      },
      testDb,
    );
    const rep = await createLoanRepayment(
      { loanId: loan.id, amountMinor: 1_500_000, remark: 'First payment' },
      testDb,
    );

    const { adapter, store, pushOrder } = createMemoryAdapter();
    const res1 = await runSync('user-sync-order', adapter, testDb);
    expect(res1.pushedCount).toBe(3); // loan + atomic(account+alloc) + repayment
    expect(store.loans).toHaveLength(1);
    expect(store.accounts).toHaveLength(1);
    expect(store.loanRepayments).toHaveLength(1);
    expect(store.accountFundingAllocations).toHaveLength(1);

    // Parents MUST push before atomic account bundle and before repayment
    const loanIdx = pushOrder.findIndex((x) => x.startsWith(`loan:${loan.id}`));
    const bundleIdx = pushOrder.findIndex((x) => x.startsWith(`accountBundle:${acc.id}`));
    const repIdx = pushOrder.findIndex((x) => x.startsWith(`repayment:${rep.id}`));
    expect(loanIdx).toBeLessThan(bundleIdx);
    expect(loanIdx).toBeLessThan(repIdx);

    // Shrink account purchase price + allocation AND shrink loan principal offline:
    // Pass 1 pushes atomic account bundle shrink FIRST, Pass 2 updates loan principal cleanly!
    await updateAccount(
      {
        id: acc.id,
        remark: 'Sync Shrunk Account',
        purchaseAmountMinor: 2_500_000,
        purchasedAt: acc.purchasedAt,
        fundingSource: 'mixed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 1_500_000 }],
      },
      testDb,
    );
    await updateLoan(
      {
        id: loan.id,
        lenderName: loan.lenderName,
        principalAmountMinor: 3_000_000,
        borrowedAt: loan.borrowedAt,
      },
      testDb,
    );
    pushOrder.length = 0;
    const shrinkRes = await runSync('user-sync-order', adapter, testDb);
    expect(shrinkRes.pushedCount).toBe(2);
    expect(pushOrder[0]).toMatch(new RegExp(`^accountBundle:${acc.id}:put:1$`));
    expect(pushOrder[1]).toBe(`loan:${loan.id}:put`);

    // Simulate failed atomic account+allocation bundle push (e.g. concurrent capacity failure on server):
    // Neither remote account nor remote allocations change, and local pending data stays intact!
    const failedAcc = await createAccount(
      {
        remark: 'Atomic Rollback Account',
        purchaseAmountMinor: 1_000_000,
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 1_000_000 }],
      },
      testDb,
    );
    const validExp = await createExpense({ remark: 'Valid Sync Exp', amountMinor: 50_000 }, testDb);
    const atomicFailAdapter: RemoteSyncAdapter = {
      ...adapter,
      async upsertAccountWithAllocations(_userId, record, allocs) {
        if (record.id === failedAcc.id) {
          throw new Error('Allocation exceeds currently available loan funds.');
        }
        return adapter.upsertAccountWithAllocations(_userId, record, allocs);
      },
    };
    await expect(runSync('user-sync-order', atomicFailAdapter, testDb)).rejects.toThrow(
      /exceeds currently available loan funds/i,
    );
    expect(store.accounts.find((a) => a.id === failedAcc.id)).toBeUndefined();
    expect(
      store.accountFundingAllocations.filter((al) => al.accountId === failedAcc.id),
    ).toHaveLength(0);
    expect((await testDb.accounts.get(failedAcc.id))?.syncStatus).toBe('pending');
    expect((await testDb.expenses.get(validExp.id))?.syncStatus).toBe('synced');
  });

  it('tracks repayment funding sources (Other Funds vs Unused Borrowed vs Split), blocks overuse, and orders sync capacity release', async () => {
    const loan = await createLoan(
      { lenderName: 'Split Lender', principalAmountMinor: 10_000_000 },
      testDb,
    );
    await createAccount(
      {
        remark: 'Purchased With 40k Borrowed',
        purchaseAmountMinor: 4_000_000,
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 4_000_000 }],
      },
      testDb,
    );

    // Default repayment uses Other Funds (unusedBorrowedMinor = 0, otherFundsMinor = 20k)
    const repOther = await createLoanRepayment(
      { loanId: loan.id, amountMinor: 2_000_000, remark: 'From sales' },
      testDb,
    );
    expect(repOther.unusedBorrowedMinor).toBe(0);
    expect(repOther.otherFundsMinor).toBe(2_000_000);

    // Unused borrowed funds left = 100k - 40k = 60k; split repayment with 30k unused + 10k other leaves 30k unused
    // Total repaid = 20k + 40k = 60k; allocated (40k) + repaidFromUnused (30k) = 70k
    const repSplit = await createLoanRepayment(
      {
        loanId: loan.id,
        amountMinor: 4_000_000,
        unusedBorrowedMinor: 3_000_000,
        remark: 'Split return',
      },
      testDb,
    );
    expect(repSplit.unusedBorrowedMinor).toBe(3_000_000);
    expect(repSplit.otherFundsMinor).toBe(1_000_000);

    // Remaining unused borrowing funds = 30k -> trying to allocate 40k MUST fail
    await expect(
      createAccount(
        {
          remark: 'Over-allocate Unused 40k',
          purchaseAmountMinor: 4_000_000,
          fundingSource: 'borrowed',
          fundingAllocations: [{ loanId: loan.id, amountMinor: 4_000_000 }],
        },
        testDb,
      ),
    ).rejects.toThrow(/exceeds remaining unused borrowing funds/i);

    // Shrinking principal to 65k (>= 60k total repaid, but < 40k allocated + 30k unused = 70k) MUST fail
    await expect(
      updateLoan(
        {
          id: loan.id,
          lenderName: loan.lenderName,
          principalAmountMinor: 6_500_000,
          borrowedAt: loan.borrowedAt,
        },
        testDb,
      ),
    ).rejects.toThrow(/allocated CODM funding plus repayments funded from unused borrowed cash/i);

    // Sync initial state cleanly
    const { adapter, store, pushOrder } = createMemoryAdapter();
    await runSync('user-split-sync', adapter, testDb);
    expect(store.loanRepayments).toHaveLength(2);

    // Edit split repayment offline to reduce unusedBorrowedMinor from 30k -> 10k, freeing 20k unused funds,
    // and immediately allocate 50k (30k + 20k) to a new purchase.
    // Pass 1 MUST push the updated repayment BEFORE Pass 2 pushes the new account allocation!
    await updateLoanRepayment(
      {
        id: repSplit.id,
        amountMinor: 4_000_000,
        unusedBorrowedMinor: 1_000_000,
        remark: 'Updated split',
        repaidAt: repSplit.repaidAt,
      },
      testDb,
    );
    const accSecond = await createAccount(
      {
        remark: 'Allocated After Freed Unused Cash',
        purchaseAmountMinor: 5_000_000,
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 5_000_000 }],
      },
      testDb,
    );
    pushOrder.length = 0;
    const syncRes = await runSync('user-split-sync', adapter, testDb);
    expect(syncRes.pushedCount).toBe(2);
    expect(pushOrder[0]).toBe(`repayment:${repSplit.id}:put`);
    expect(pushOrder[1]).toBe(`accountBundle:${accSecond.id}:put:1`);
  });

  it('recovers cleanly via SyncConflict when PostgreSQL rejects a concurrent TOCTOU account write', async () => {
    const loan = await createLoan(
      { lenderName: 'Race Lender', principalAmountMinor: 8_000_000 },
      testDb,
    );
    const acc = await createAccount(
      {
        remark: 'Initial Race Account',
        purchaseAmountMinor: 4_000_000,
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 4_000_000 }],
      },
      testDb,
    );

    const { adapter, store } = createMemoryAdapter();
    await runSync('user-race', adapter, testDb);

    // Local device edits account offline (still thinks server is at v1)
    await updateAccount(
      {
        id: acc.id,
        remark: 'Local Concurrent Edit',
        purchaseAmountMinor: 5_000_000,
        purchasedAt: acc.purchasedAt,
        fundingSource: 'mixed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 3_000_000 }],
      },
      testDb,
    );

    // Simulate another session committing v2 on the server right after this device's initial fetchAll:
    let injectedRace = false;
    const raceAdapter: RemoteSyncAdapter = {
      ...adapter,
      async fetchAll(userId) {
        const snapshot = await adapter.fetchAll(userId);
        if (!injectedRace) {
          injectedRace = true;
          // Mutate remote store AFTER fetchAll returns v1 snapshot -> next RPC sees v2 !== expected v1!
          store.accounts = store.accounts.map((a) =>
            a.id === acc.id ? { ...a, remark: 'Remote Concurrent Commit', version: 2 } : a,
          );
        }
        return snapshot;
      },
    };

    // Pass 3 RPC hits PostgreSQL Concurrency conflict; local record MUST remain pending without data loss
    await expect(runSync('user-race', raceAdapter, testDb)).rejects.toThrow(/Concurrency conflict/i);
    const pendingAfterRace = await testDb.accounts.get(acc.id);
    expect(pendingAfterRace?.syncStatus).toBe('pending');
    expect(pendingAfterRace?.remark).toBe('Local Concurrent Edit');

    // Subsequent sync automatically pulls remote v2, flags structured SyncConflict (with allocations), and recovers via keep_remote!
    const conflictRun = await runSync('user-race', adapter, testDb);
    expect(conflictRun.conflictCount).toBe(1);
    const conflict = await testDb.syncConflicts.get(`account:${acc.id}`);
    expect(conflict).toBeDefined();
    expect(conflict?.localAllocations).toHaveLength(1);
    expect(conflict?.remoteAllocations).toHaveLength(1);

    await resolveSyncConflict(`account:${acc.id}`, 'keep_remote', testDb);
    expect((await testDb.accounts.get(acc.id))?.remark).toBe('Remote Concurrent Commit');
    expect((await testDb.accounts.get(acc.id))?.syncStatus).toBe('synced');
    expect(await testDb.syncConflicts.count()).toBe(0);
  });

  it('executes local multi-hop trade chains, validates guards, safely undoes latest trade, and protects v4 backups', async () => {
    const l1 = await createLoan(
      { lenderName: 'Trade Loan 1', principalAmountMinor: 10_000_000, borrowedAt: '2026-09-01T10:00:00Z' },
      testDb,
    );
    const l2 = await createLoan(
      { lenderName: 'Trade Loan 2', principalAmountMinor: 5_000_000, borrowedAt: '2026-09-01T10:00:00Z' },
      testDb,
    );
    const accA = await createAccount(
      {
        remark: 'Origin Mixed',
        purchaseAmountMinor: 10_000_000,
        purchasedAt: '2026-09-02T10:00:00Z',
        fundingSource: 'mixed',
        fundingAllocations: [{ loanId: l1.id, amountMinor: 6_000_000 }],
      },
      testDb,
    );

    // Resold accounts cannot be traded
    const resold = await createResoldAccount(
      {
        remark: 'Resold Only',
        supplierCostMinor: 2_000_000,
        sellingPriceMinor: 3_000_000,
      },
      testDb,
    );
    await expect(
      executeAccountTrade(
        {
          outgoingAccountId: resold.id,
          incomingRemark: 'Invalid',
          tradeMode: 'direct_exchange',
        },
        testDb,
      ),
    ).rejects.toThrow(/reselling records cannot be traded/i);

    // Hop 1: Pay 20k extra borrowed from l2 -> B carries 120k (40k personal + 80k borrowed)
    const hop1 = await executeAccountTrade(
      {
        outgoingAccountId: accA.id,
        incomingRemark: 'Account B',
        tradeMode: 'pay_cash',
        cashAmountMinor: 2_000_000,
        extraFundingSource: 'borrowed',
        extraFundingAllocations: [{ loanId: l2.id, amountMinor: 2_000_000 }],
        tradedAt: '2026-09-05T10:00:00Z',
      },
      testDb,
    );
    expect(hop1.incomingAccount.purchaseAmountMinor).toBe(12_000_000);
    expect(hop1.incomingAccount.carryingBorrowedMinor).toBe(8_000_000);
    expect(hop1.incomingAccount.fundingSource).toBe('mixed');

    // Hop 2: Receive 50k cash -> Personal-First leaves C with 70k carrying cost (all 70k borrowed)
    const hop2 = await executeAccountTrade(
      {
        outgoingAccountId: hop1.incomingAccount.id,
        incomingRemark: 'Account C',
        tradeMode: 'receive_cash',
        cashAmountMinor: 5_000_000,
        tradedAt: '2026-09-08T10:00:00Z',
      },
      testDb,
    );
    expect(hop2.incomingAccount.purchaseAmountMinor).toBe(7_000_000);
    expect(hop2.incomingAccount.carryingBorrowedMinor).toBe(7_000_000);
    expect(hop2.incomingAccount.fundingSource).toBe('borrowed');

    // Intermediate trade (hop1) cannot be deleted, cost-edited, or undone while hop2 exists
    await expect(undoAccountTrade(hop1.trade.id, testDb)).rejects.toThrow(/downstream/i);
    await expect(deleteAccount(accA.id, testDb)).rejects.toThrow(/Undo/i);
    await expect(deleteAccount(hop2.incomingAccount.id, testDb)).rejects.toThrow(/Undo/i);
    await expect(
      updateAccount(
        {
          id: hop2.incomingAccount.id,
          remark: 'Bad Cost Tamper',
          purchaseAmountMinor: 1_000_000,
          purchasedAt: hop2.incomingAccount.purchasedAt,
        },
        testDb,
      ),
    ).rejects.toThrow(/cannot be edited directly/i);

    // Notes update preserves financials
    const updatedMeta = await updateAccountTradeMetadata(
      { id: hop2.trade.id, notes: 'Clean swap + cash', estimatedIncomingValueMinor: 9_500_000 },
      testDb,
    );
    expect(updatedMeta.notes).toBe('Clean swap + cash');
    expect((await testDb.accounts.get(hop2.incomingAccount.id))?.estimatedValueMinor).toBe(9_500_000);

    // v5 Backup export/restore roundtrip & v3 downgrade guard
    const backupV4 = await exportBackupPayload(testDb);
    expect(backupV4.schemaVersion).toBe(5);
    expect(backupV4.accountTrades).toHaveLength(2);

    const v3Downgrade = { ...backupV4, schemaVersion: 3 };
    await expect(importBackupPayload(v3Downgrade, testDb)).rejects.toThrow(/trade-in records/i);

    const restoreDb = new EvannFinanceDB(`EvannRestore_${Math.random().toString(36).slice(2)}`);
    await restoreDb.open();
    const restoreCounts = await importBackupPayload(backupV4, restoreDb);
    expect(restoreCounts.accountTrades).toBe(2);
    await restoreDb.close();
    await restoreDb.delete();

    // Undo hop2 safely restores B; then mark B sold cleanly preserving tradeType = 'trade_in'
    await undoAccountTrade(hop2.trade.id, testDb);
    const restoredB = await testDb.accounts.get(hop1.incomingAccount.id);
    expect(restoredB?.status).toBe('unsold');
    expect(restoredB?.tradeType).toBe('trade_in');

    const soldB = await markAccountSold(
      { id: hop1.incomingAccount.id, sellingAmountMinor: 15_000_000 },
      testDb,
    );
    expect(soldB.tradeType).toBe('trade_in');
    await expect(undoAccountTrade(hop1.trade.id, testDb)).rejects.toThrow(/Undo the sale/i);
  });

  it('syncs offline multi-hop trade chains topologically, reconciles operationId retries, and resolves trade conflicts', async () => {
    const loan = await createLoan(
      { lenderName: 'Offline Sync Loan', principalAmountMinor: 10_000_000, borrowedAt: '2026-10-01T10:00:00Z' },
      testDb,
    );
    const accA = await createAccount(
      {
        remark: 'Offline Starter',
        purchaseAmountMinor: 8_000_000,
        purchasedAt: '2026-10-02T10:00:00Z',
        fundingSource: 'borrowed',
        fundingAllocations: [{ loanId: loan.id, amountMinor: 8_000_000 }],
      },
      testDb,
    );
    const t1 = await executeAccountTrade(
      {
        outgoingAccountId: accA.id,
        incomingRemark: 'Hop 1 Account',
        tradeMode: 'pay_cash',
        cashAmountMinor: 2_000_000,
        extraFundingSource: 'borrowed',
        extraFundingAllocations: [{ loanId: loan.id, amountMinor: 2_000_000 }],
        tradedAt: '2026-10-03T10:00:00Z',
      },
      testDb,
    );
    const t2 = await executeAccountTrade(
      {
        outgoingAccountId: t1.incomingAccount.id,
        incomingRemark: 'Hop 2 Final Account',
        tradeMode: 'receive_cash',
        cashAmountMinor: 3_000_000,
        tradedAt: '2026-10-04T10:00:00Z',
      },
      testDb,
    );
    await markAccountSold(
      { id: t2.incomingAccount.id, sellingAmountMinor: 9_000_000, soldAt: '2026-10-05T10:00:00Z' },
      testDb,
    );

    // Multi-hop offline create -> trade -> trade -> sell pushes in clean causal order!
    const { adapter, store, pushOrder } = createMemoryAdapter();
    const res1 = await runSync('user-trade-sync', adapter, testDb);
    expect(res1.conflictCount).toBe(0);
    expect(store.accountTrades).toHaveLength(2);
    expect(pushOrder.indexOf(`accountBundle:${accA.id}:put:1`)).toBeLessThan(
      pushOrder.indexOf(`trade:${t1.trade.id}:exec`),
    );
    expect(pushOrder.indexOf(`trade:${t1.trade.id}:exec`)).toBeLessThan(
      pushOrder.indexOf(`trade:${t2.trade.id}:exec`),
    );
    expect(store.accounts.find((a) => a.id === t2.incomingAccount.id)?.status).toBe('sold');

    // Simulate operationId retry recovery (remote committed trade, response dropped offline)
    await undoAccountSale(t2.incomingAccount.id, testDb);
    await runSync('user-trade-sync', adapter, testDb);
    const retryOpRes = await executeAccountTrade(
      {
        outgoingAccountId: t2.incomingAccount.id,
        incomingRemark: 'Hop 3 Retry',
        tradeMode: 'direct_exchange',
        tradedAt: '2026-10-06T10:00:00Z',
      },
      testDb,
    );
    let dropOnce = true;
    const flakyAdapter: RemoteSyncAdapter = {
      ...adapter,
      async executeAccountTrade(uid, params) {
        const committed = await adapter.executeAccountTrade!(uid, params);
        if (dropOnce) {
          dropOnce = false;
          throw new Error('Network connection lost after server commit.');
        }
        return committed;
      },
    };
    await expect(runSync('user-trade-sync', flakyAdapter, testDb)).rejects.toThrow(/Network connection lost/i);
    // Subsequent sync reconciles via operationId without duplicate or error!
    await runSync('user-trade-sync', adapter, testDb);
    expect((await testDb.accountTrades.get(retryOpRes.trade.id))?.syncStatus).toBe('synced');
    expect(store.accountTrades!.filter((t) => !t.deletedAt)).toHaveLength(3);

    // Offline Undo sync releases trade & incoming account cleanly on server
    await undoAccountTrade(retryOpRes.trade.id, testDb);
    await runSync('user-trade-sync', adapter, testDb);
    expect(store.accountTrades!.find((t) => t.id === retryOpRes.trade.id)?.deletedAt).not.toBeNull();
    expect(store.accounts.find((a) => a.id === t2.incomingAccount.id)?.status).toBe('unsold');

    // Competing trade on two devices produces account_trade SyncConflict & resolves safely with keep_remote
    await executeAccountTrade(
      {
        outgoingAccountId: t2.incomingAccount.id,
        incomingRemark: 'Offline Competing Account',
        tradeMode: 'direct_exchange',
        tradedAt: '2026-10-07T10:00:00Z',
      },
      testDb,
    );
    store.accounts = store.accounts.map((a) =>
      a.id === t2.incomingAccount.id
        ? { ...a, status: 'traded', tradedAt: '2026-10-07T09:00:00Z', version: a.version + 1 }
        : a,
    );
    store.accountTrades!.push({
      ...retryOpRes.trade,
      id: 'remote-competing-trade',
      operationId: 'remote-competing-op',
      outgoingAccountId: t2.incomingAccount.id,
      incomingAccountId: 'remote-competing-incoming',
      deletedAt: null,
      version: 1,
    });

    const conflictRes = await runSync('user-trade-sync', adapter, testDb);
    expect(conflictRes.conflictCount).toBe(1);
    const conflicts = await testDb.syncConflicts.toArray();
    expect(conflicts[0].entityType).toBe('account_trade');
    await expect(
      resolveSyncConflict(conflicts[0].id, 'keep_local', testDb),
    ).rejects.toThrow(/Keep Cloud/i);
    await resolveSyncConflict(conflicts[0].id, 'keep_remote', testDb);
    expect(await testDb.syncConflicts.count()).toBe(0);

    // Offline trade that is undone BEFORE synchronization creates ZERO orphaned remote trade/trade-in/allocation records
    const extraLoan = await createLoan(
      { lenderName: 'Pre-Sync Undo Loan', principalAmountMinor: 4_000_000, borrowedAt: '2026-10-01T10:00:00Z' },
      testDb,
    );
    const offlineOnlyAcc = await createAccount(
      {
        remark: 'Pre-Sync Only Undo Test',
        purchaseAmountMinor: 5_000_000,
        purchasedAt: '2026-10-01T10:00:00Z',
      },
      testDb,
    );
    const errTrade = await executeAccountTrade(
      {
        outgoingAccountId: offlineOnlyAcc.id,
        incomingRemark: 'Erroneous Offline Swap',
        tradeMode: 'pay_cash',
        cashAmountMinor: 2_000_000,
        extraFundingSource: 'borrowed',
        extraFundingAllocations: [{ loanId: extraLoan.id, amountMinor: 2_000_000 }],
        tradedAt: '2026-10-08T10:00:00Z',
      },
      testDb,
    );
    await undoAccountTrade(errTrade.trade.id, testDb);

    const beforeSyncRemoteTrades = (store.accountTrades ?? []).length;
    const beforeSyncRemoteTradeInAccounts = store.accounts.filter((a) => a.tradeType === 'trade_in').length;
    await runSync('user-trade-sync', adapter, testDb);

    expect((store.accountTrades ?? []).length).toBe(beforeSyncRemoteTrades);
    expect(store.accounts.filter((a) => a.tradeType === 'trade_in').length).toBe(
      beforeSyncRemoteTradeInAccounts,
    );
    expect(
      store.accounts.find((a) => a.id === offlineOnlyAcc.id)?.status,
    ).toBe('unsold');
    expect(
      store.accountFundingAllocations.filter((al) => al.tradeId === errTrade.trade.id),
    ).toHaveLength(0);
  });

  it('prevents replay of an already-undone remote trade from reactivating locally or remotely and ignores mutable remark edits during retry', async () => {
    const loan = await createLoan(
      { lenderName: 'Replay Guard Loan', principalAmountMinor: 5_000_000, borrowedAt: '2026-10-01T10:00:00Z' },
      testDb,
    );
    const starterAcc = await createAccount(
      {
        remark: 'Replay Guard Origin',
        purchaseAmountMinor: 5_000_000,
        purchasedAt: '2026-10-02T10:00:00Z',
      },
      testDb,
    );
    const { adapter, store } = createMemoryAdapter();
    await runSync('user-replay-guard', adapter, testDb);

    // Offline trade where server committed + another device undid it before this device saw the commit ACK
    const specTrade = await executeAccountTrade(
      {
        outgoingAccountId: starterAcc.id,
        incomingRemark: 'Speculative Trade-In',
        tradeMode: 'pay_cash',
        cashAmountMinor: 1_500_000,
        extraFundingSource: 'borrowed',
        extraFundingAllocations: [{ loanId: loan.id, amountMinor: 1_500_000 }],
        tradedAt: '2026-10-05T10:00:00Z',
      },
      testDb,
    );

    // Push once via adapter then immediately undo remotely via adapter to simulate Device B undoing while Device A missed ACK
    await adapter.executeAccountTrade!('user-replay-guard', {
      trade: specTrade.trade,
      outgoingAccount: { ...specTrade.outgoingAccount, status: 'unsold', tradedAt: null, serverVersion: 1 },
      incomingAccount: specTrade.incomingAccount,
      extraAllocations: specTrade.allocations,
    });
    const remTradeBeforeUndo = store.accountTrades!.find((t) => t.id === specTrade.trade.id)!;
    const remOutBeforeUndo = store.accounts.find((a) => a.id === starterAcc.id)!;
    const remInBeforeUndo = store.accounts.find((a) => a.id === specTrade.incomingAccount.id)!;
    await adapter.undoAccountTrade!('user-replay-guard', {
      trade: { ...remTradeBeforeUndo, deletedAt: '2026-10-06T10:00:00Z', serverVersion: remTradeBeforeUndo.version },
      outgoingAccount: { ...remOutBeforeUndo, serverVersion: remOutBeforeUndo.version },
      incomingAccount: { ...remInBeforeUndo, serverVersion: remInBeforeUndo.version },
    });

    // Running sync now sees already-undone remote trade -> flags conflict, never calls executeAccountTrade, keeps remote undone!
    const syncRes = await runSync('user-replay-guard', adapter, testDb);
    expect(syncRes.conflictCount).toBe(1);
    expect(store.accountTrades!.find((t) => t.id === specTrade.trade.id)?.deletedAt).not.toBeNull();
    expect(store.accounts.find((a) => a.id === starterAcc.id)?.status).toBe('unsold');

    const conflicts = await testDb.syncConflicts.toArray();
    expect(conflicts[0].entityType).toBe('account_trade');
    await expect(resolveSyncConflict(conflicts[0].id, 'keep_local', testDb)).rejects.toThrow(/cannot be reactivated/i);

    await resolveSyncConflict(conflicts[0].id, 'keep_remote', testDb);
    expect(await testDb.syncConflicts.count()).toBe(0);
    expect((await testDb.accounts.get(starterAcc.id))?.status).toBe('unsold');
    expect(await testDb.accounts.get(specTrade.incomingAccount.id)).toBeUndefined();
    expect(await testDb.accountFundingAllocations.where('tradeId').equals(specTrade.trade.id).count()).toBe(0);

    // Subsequent sync leaves everything cleanly converged with zero active trades
    await runSync('user-replay-guard', adapter, testDb);
    expect((await testDb.accountTrades.toArray()).filter((t) => !t.deletedAt)).toHaveLength(0);

    // Now verify remark/notes edit remotely does NOT break operationId retry reconciliation
    const secondTrade = await executeAccountTrade(
      {
        outgoingAccountId: starterAcc.id,
        incomingRemark: 'Initial Trade-In Title',
        tradeMode: 'direct_exchange',
        notes: 'Initial Notes',
        tradedAt: '2026-10-08T10:00:00Z',
      },
      testDb,
    );
    await adapter.executeAccountTrade!('user-replay-guard', {
      trade: secondTrade.trade,
      outgoingAccount: { ...secondTrade.outgoingAccount, status: 'unsold', tradedAt: null, serverVersion: 3 },
      incomingAccount: secondTrade.incomingAccount,
      extraAllocations: [],
    });
    // Mutate incoming remark and trade notes remotely after commit before local ACK
    store.accounts = store.accounts.map((a) =>
      a.id === secondTrade.incomingAccount.id
        ? { ...a, remark: 'Renamed Trade-In Title', version: a.version + 1 }
        : a,
    );
    store.accountTrades = store.accountTrades!.map((t) =>
      t.id === secondTrade.trade.id
        ? { ...t, notes: 'Edited Remote Notes', version: t.version + 1 }
        : t,
    );

    const retryRecon = await runSync('user-replay-guard', adapter, testDb);
    expect(retryRecon.conflictCount).toBe(0);
    expect(store.accountTrades!.filter((t) => !t.deletedAt)).toHaveLength(1);
    expect((await testDb.accountTrades.get(secondTrade.trade.id))?.syncStatus).toBe('synced');
    expect((await testDb.accounts.get(secondTrade.incomingAccount.id))?.remark).toBe('Renamed Trade-In Title');

    // Offline undo vs remote sale -> SyncConflict flagged & recovered cleanly via keep_remote
    await markAccountSold(
      { id: secondTrade.incomingAccount.id, sellingAmountMinor: 6_500_000, soldAt: '2026-10-09T10:00:00Z' },
      testDb,
    );
    await undoAccountTrade(secondTrade.trade.id, testDb).catch(() => {});
    // Simulate remote selling incomingAccount while local client had only executed undo locally
    const curLocalIn = (await testDb.accounts.get(secondTrade.incomingAccount.id))!;
    await testDb.accounts.put({ ...curLocalIn, status: 'unsold', sellingAmountMinor: null, soldAt: null, syncStatus: 'synced' });
    store.accounts = store.accounts.map((a) =>
      a.id === secondTrade.incomingAccount.id
        ? { ...a, status: 'sold', sellingAmountMinor: 6_500_000, soldAt: '2026-10-09T10:00:00Z', version: a.version + 1 }
        : a,
    );
    await undoAccountTrade(secondTrade.trade.id, testDb);
    const undoConflictRes = await runSync('user-replay-guard', adapter, testDb);
    expect(undoConflictRes.conflictCount).toBe(1);
    await resolveSyncConflict(`account_trade:${secondTrade.trade.id}`, 'keep_remote', testDb);
    const postResolveSync = await runSync('user-replay-guard', adapter, testDb);
    expect(postResolveSync.conflictCount).toBe(0);
    expect((await testDb.accounts.get(starterAcc.id))?.status).toBe('traded');
    expect((await testDb.accounts.get(secondTrade.incomingAccount.id))?.status).toBe('sold');
  });

  it('persists opening balances, blocks duplicates, converts income/expense atomically, protects v5 backups, and syncs/resolves conflicts', async () => {
    // Negative & positive opening balance creation + duplicate block
    const obNeg = await createOpeningBalance(
      { amountMinor: -500_000, effectiveAt: '2026-11-01T10:00:00Z', remark: 'Initial deficit' },
      testDb,
    );
    expect(obNeg.amountMinor).toBe(-500_000);
    await expect(
      createOpeningBalance(
        { amountMinor: 6_000_000, effectiveAt: '2026-11-02T10:00:00Z', remark: 'Dup' },
        testDb,
      ),
    ).rejects.toThrow(/already exists/i);

    const obEdited = await updateOpeningBalance(
      { id: obNeg.id, amountMinor: 6_000_000, effectiveAt: '2026-11-01T10:00:00Z', remark: 'Updated opening' },
      testDb,
    );
    expect(obEdited.amountMinor).toBe(6_000_000);

    // Backup v5 export/restore & downgrade guard
    const backupV5 = await exportBackupPayload(testDb);
    expect(backupV5.schemaVersion).toBe(5);
    expect(backupV5.openingBalances).toHaveLength(1);
    await expect(importBackupPayload({ ...backupV5, schemaVersion: 4 }, testDb)).rejects.toThrow(
      /opening balance/i,
    );

    // Deleting opening balance allows converting an existing Other Income atomically
    await deleteOpeningBalance(obEdited.id, testDb);
    const { adapter, store } = createMemoryAdapter();
    await runSync('user-ob', adapter, testDb);

    const prevIncome = await createOtherIncome(
      { remark: 'Nov remaining', amountMinor: 6_000_000, occurredAt: '2026-11-30T10:00:00Z' },
      testDb,
    );
    await runSync('user-ob', adapter, testDb);

    const convertedOb = await convertRecordToOpeningBalance(
      {
        sourceType: 'income',
        sourceId: prevIncome.id,
        amountMinor: 6_000_000,
        effectiveAt: '2026-11-30T10:00:00Z',
        remark: 'Nov carry over',
      },
      testDb,
    );
    const softDeletedIncome = await testDb.otherIncomes.get(prevIncome.id);
    expect(softDeletedIncome?.deletedAt).not.toBeNull();
    expect(convertedOb.convertedFromType).toBe('income');
    expect(convertedOb.convertedFromId).toBe(prevIncome.id);

    // Sync atomic conversion -> server has active opening balance & soft-deleted source income with zero conflicts
    const convSync = await runSync('user-ob', adapter, testDb);
    expect(convSync.conflictCount).toBe(0);
    expect(store.openingBalances?.filter((o) => !o.deletedAt)).toHaveLength(1);
    expect(store.otherIncomes[0].deletedAt).not.toBeNull();

    // Concurrent competing conversions on two offline devices -> unconfirmed resolutions rejected;
    // confirming keep_local restores cloud source cleanly while preserving local conversion link!
    const deviceB = new EvannFinanceDB(`EvannObB_${Math.random().toString(36).slice(2)}`);
    await deviceB.open();
    const expB = await createExpense(
      { remark: 'Misclassified deficit', amountMinor: 250_000, occurredAt: '2026-11-15T10:00:00Z' },
      deviceB,
    );
    await convertRecordToOpeningBalance(
      {
        sourceType: 'expense',
        sourceId: expB.id,
        amountMinor: -250_000,
        effectiveAt: '2026-11-15T10:00:00Z',
        remark: 'Device B opening deficit',
      },
      deviceB,
    );
    const conflictRes = await runSync('user-ob', adapter, deviceB);
    expect(conflictRes.conflictCount).toBe(1);
    const compConflictId = (await deviceB.syncConflicts.toArray())[0].id;

    // Must reject unconfirmed keep_local, missing competingRemoteSourceAction, AND unconfirmed keep_remote!
    await expect(
      resolveSyncConflict(compConflictId, 'keep_local', deviceB),
    ).rejects.toThrow(/Confirm explicitly/i);
    await expect(
      resolveSyncConflict(compConflictId, 'keep_local', deviceB, {
        confirmSemanticChange: true,
      }),
    ).rejects.toThrow(/restore the cloud conversion/i);
    await expect(
      resolveSyncConflict(compConflictId, 'keep_remote', deviceB),
    ).rejects.toThrow(/restore the original/i);

    await resolveSyncConflict(compConflictId, 'keep_local', deviceB, {
      confirmSemanticChange: true,
      competingRemoteSourceAction: 'restore_source',
    });
    const finalSyncB = await runSync('user-ob', adapter, deviceB);
    expect(finalSyncB.conflictCount).toBe(0);
    const activeOnServer = store.openingBalances!.filter((o) => !o.deletedAt);
    expect(activeOnServer).toHaveLength(1);
    expect(activeOnServer[0].amountMinor).toBe(-250_000);
    expect(activeOnServer[0].convertedFromType).toBe('expense');
    expect(activeOnServer[0].convertedFromId).toBe(expB.id);
    // Remote's original income was restored cleanly without silent loss!
    expect(store.otherIncomes.find((i) => i.id === prevIncome.id)?.deletedAt).toBeNull();
    expect(store.expenses.find((e) => e.id === expB.id)?.deletedAt).not.toBeNull();

    // Now test competing conversion resolved via confirmed keep_remote -> restores expB cleanly without losing it!
    const deviceC = new EvannFinanceDB(`EvannObC_${Math.random().toString(36).slice(2)}`);
    await deviceC.open();
    const incC = await createOtherIncome(
      { remark: 'Competing remote keep test', amountMinor: 400_000, occurredAt: '2026-11-20T10:00:00Z' },
      deviceC,
    );
    await convertRecordToOpeningBalance(
      {
        sourceType: 'income',
        sourceId: incC.id,
        amountMinor: 400_000,
        effectiveAt: '2026-11-20T10:00:00Z',
        remark: 'Device C opening',
      },
      deviceC,
    );
    const syncCConflict = await runSync('user-ob', adapter, deviceC);
    expect(syncCConflict.conflictCount).toBe(1);
    const compCId = (await deviceC.syncConflicts.toArray())[0].id;
    await resolveSyncConflict(compCId, 'keep_remote', deviceC, {
      confirmSemanticChange: true,
    });
    const finalSyncC = await runSync('user-ob', adapter, deviceC);
    expect(finalSyncC.conflictCount).toBe(0);
    expect((await deviceC.otherIncomes.get(incC.id))?.deletedAt).toBeNull();
    expect((await deviceC.openingBalances.toArray()).filter((o) => !o.deletedAt)[0]?.id).toBe(
      activeOnServer[0].id,
    );

    await deviceC.close();
    await deviceC.delete();
    await deviceB.close();
    await deviceB.delete();
  });

  it('handles conversion reversal vs permanent deletion, and resolves source-edit and source-delete vs conversion conflicts cleanly', async () => {
    const { adapter, store } = createMemoryAdapter();

    // 1. Seed Expense 60,000 synced on server (Scenario B: mislogged Rs. 60,000 starting cash)
    const expWrong = await createExpense(
      { remark: 'Previous month cash mislogged', amountMinor: 6_000_000, occurredAt: '2026-11-30T10:00:00Z' },
      testDb,
    );
    await runSync('user-rev', adapter, testDb);

    // Convert to +60,000 opening balance
    const convB = await convertRecordToOpeningBalance(
      {
        sourceType: 'expense',
        sourceId: expWrong.id,
        amountMinor: 6_000_000,
        effectiveAt: '2026-11-30T10:00:00Z',
        remark: 'Corrected opening cash',
      },
      testDb,
    );
    await runSync('user-rev', adapter, testDb);
    expect(store.openingBalances!.filter((o) => !o.deletedAt)).toHaveLength(1);
    expect(store.expenses[0].deletedAt).not.toBeNull();

    // Explicit Reversal restores original Expense atomically without losing or duplicating it
    const revRes = await reverseOpeningBalanceConversion(convB.id, testDb);
    expect(revRes.restoredSourceId).toBe(expWrong.id);
    expect((await testDb.expenses.get(expWrong.id))?.deletedAt).toBeNull();
    expect((await testDb.openingBalances.get(convB.id))?.conversionReversedAt).not.toBeNull();

    const syncAfterRev = await runSync('user-rev', adapter, testDb);
    expect(syncAfterRev.conflictCount).toBe(0);
    expect(store.openingBalances!.filter((o) => !o.deletedAt)).toHaveLength(0);
    expect(store.expenses[0].deletedAt).toBeNull();

    // Re-convert then delete permanently -> original Expense remains retired (not restored or lost silently)
    const convAgain = await convertRecordToOpeningBalance(
      {
        sourceType: 'expense',
        sourceId: expWrong.id,
        amountMinor: 6_000_000,
        effectiveAt: '2026-11-30T10:00:00Z',
        remark: 'Re-converted opening cash',
      },
      testDb,
    );
    await runSync('user-rev', adapter, testDb);
    await deleteOpeningBalance(convAgain.id, testDb);
    await runSync('user-rev', adapter, testDb);
    expect(store.openingBalances!.filter((o) => !o.deletedAt)).toHaveLength(0);
    expect(store.expenses[0].deletedAt).not.toBeNull();

    // 2. Source edit vs conversion offline conflict + keep_local recovery
    const incLive = await createOtherIncome(
      { remark: 'Initial pot', amountMinor: 3_000_000, occurredAt: '2026-12-01T10:00:00Z' },
      testDb,
    );
    await runSync('user-rev', adapter, testDb);

    // Server edits incLive remotely while local offline device converts incLive
    store.otherIncomes = store.otherIncomes.map((i) =>
      i.id === incLive.id ? { ...i, remark: 'Renamed remotely', version: i.version + 1 } : i,
    );
    await convertRecordToOpeningBalance(
      {
        sourceType: 'income',
        sourceId: incLive.id,
        amountMinor: 3_000_000,
        effectiveAt: '2026-12-01T10:00:00Z',
        remark: 'Local conv after remote edit',
      },
      testDb,
    );
    const editConflict = await runSync('user-rev', adapter, testDb);
    expect(editConflict.conflictCount).toBe(1);
    const cEdit = (await testDb.syncConflicts.toArray())[0];
    await resolveSyncConflict(cEdit.id, 'keep_local', testDb);
    const afterKeepLocal = await runSync('user-rev', adapter, testDb);
    expect(afterKeepLocal.conflictCount).toBe(0);
    expect(store.openingBalances!.filter((o) => !o.deletedAt)).toHaveLength(1);

    // Reverse, then test source deletion vs conversion resolved cleanly via keep_remote (no orphan tombstone)
    const activeOb = (await testDb.openingBalances.toArray()).find((o) => !o.deletedAt)!;
    await reverseOpeningBalanceConversion(activeOb.id, testDb);
    await runSync('user-rev', adapter, testDb);

    store.otherIncomes = store.otherIncomes.map((i) =>
      i.id === incLive.id
        ? { ...i, deletedAt: '2026-12-02T10:00:00Z', version: i.version + 1 }
        : i,
    );
    await convertRecordToOpeningBalance(
      {
        sourceType: 'income',
        sourceId: incLive.id,
        amountMinor: 3_000_000,
        effectiveAt: '2026-12-01T10:00:00Z',
        remark: 'Local conv vs remote delete',
      },
      testDb,
    );
    const delConflict = await runSync('user-rev', adapter, testDb);
    expect(delConflict.conflictCount).toBe(1);
    const cDel = (await testDb.syncConflicts.toArray())[0];
    // Attempting keep_local on a remotely deleted source WITHOUT confirmation must fail (cannot silently turn into cash injection)
    await expect(resolveSyncConflict(cDel.id, 'keep_local', testDb)).rejects.toThrow(
      /standalone Opening Balance/i,
    );
    await resolveSyncConflict(cDel.id, 'keep_remote', testDb);
    const afterKeepRemote = await runSync('user-rev', adapter, testDb);
    expect(afterKeepRemote.conflictCount).toBe(0);
    expect(store.openingBalances!.filter((o) => !o.deletedAt)).toHaveLength(0);
    expect((await testDb.openingBalances.toArray()).filter((o) => !o.deletedAt)).toHaveLength(0);
    expect((await testDb.otherIncomes.get(incLive.id))?.deletedAt).not.toBeNull();
  });

  it('recovers safely when a competing opening balance replacement is interrupted before, between, or after commits', async () => {
    const { adapter, store } = createMemoryAdapter();

    // Seed cloud with converted OB_A from incA
    const deviceA = new EvannFinanceDB(`EvannRepA_${Math.random().toString(36).slice(2)}`);
    await deviceA.open();
    const incA = await createOtherIncome(
      { remark: 'Cloud Nov cash', amountMinor: 6_000_000, occurredAt: '2026-11-28T10:00:00Z' },
      deviceA,
    );
    const obA = await convertRecordToOpeningBalance(
      {
        sourceType: 'income',
        sourceId: incA.id,
        amountMinor: 6_000_000,
        effectiveAt: '2026-11-28T10:00:00Z',
        remark: 'Cloud OB_A',
      },
      deviceA,
    );
    await runSync('user-int', adapter, deviceA);

    // Offline Device B converts expB -> obB
    const expB = await createExpense(
      { remark: 'Local mislogged 20k', amountMinor: 2_000_000, occurredAt: '2026-11-29T10:00:00Z' },
      testDb,
    );
    const obB = await convertRecordToOpeningBalance(
      {
        sourceType: 'expense',
        sourceId: expB.id,
        amountMinor: 2_000_000,
        effectiveAt: '2026-11-29T10:00:00Z',
        remark: 'Local OB_B',
      },
      testDb,
    );
    const cRes = await runSync('user-int', adapter, testDb);
    expect(cRes.conflictCount).toBe(1);

    await resolveSyncConflict(`opening_balance:${obB.id}`, 'keep_local', testDb, {
      confirmSemanticChange: true,
      competingRemoteSourceAction: 'restore_source',
    });

    // Failure 1: Network drops BEFORE OB_A reversal executes -> OB_B must NOT push prematurely or raise fake SyncConflict!
    const origReverse = adapter.reverseOpeningBalanceConversion!;
    adapter.reverseOpeningBalanceConversion = async () => {
      throw new Error('Network error: connection dropped');
    };
    await expect(runSync('user-int', adapter, testDb)).rejects.toThrow(/Network error/i);
    expect(await testDb.syncConflicts.count()).toBe(0);
    expect(store.openingBalances!.filter((o) => !o.deletedAt).map((o) => o.id)).toEqual([obA.id]);

    // Failure 2: OB_A reversal COMMITS on server, then network drops BEFORE OB_B conversion commits!
    adapter.reverseOpeningBalanceConversion = origReverse;
    const origConvert = adapter.convertToOpeningBalance!;
    adapter.convertToOpeningBalance = async () => {
      throw new Error('Network error: interrupted between OB_A reverse and OB_B convert');
    };
    await expect(runSync('user-int', adapter, testDb)).rejects.toThrow(/interrupted/i);
    expect(await testDb.syncConflicts.count()).toBe(0);
    // OB_A already cleanly reversed and incA restored on server; OB_B still pending locally
    expect(store.otherIncomes.find((i) => i.id === incA.id)?.deletedAt).toBeNull();
    expect(store.openingBalances!.filter((o) => !o.deletedAt)).toHaveLength(0);
    expect((await testDb.openingBalances.get(obB.id))?.syncStatus).toBe('pending');

    // Failure 3: Post-commit network drop on OB_B (server commits OB_B, response lost before local save)
    adapter.convertToOpeningBalance = async (uid, params) => {
      await origConvert(uid, params);
      throw new Error('Network error: post-commit timeout');
    };
    await expect(runSync('user-int', adapter, testDb)).rejects.toThrow(/post-commit timeout/i);
    expect(store.openingBalances!.filter((o) => !o.deletedAt).map((o) => o.id)).toEqual([obB.id]);

    // Final retry with healthy network -> reconciles OB_B idempotently via operationId with 0 errors and 0 conflicts!
    adapter.convertToOpeningBalance = origConvert;
    const finalRes = await runSync('user-int', adapter, testDb);
    expect(finalRes.conflictCount).toBe(0);
    expect(store.openingBalances!.filter((o) => !o.deletedAt).map((o) => o.id)).toEqual([obB.id]);
    expect(store.expenses.find((e) => e.id === expB.id)?.deletedAt).not.toBeNull();
    expect(store.otherIncomes.find((i) => i.id === incA.id)?.deletedAt).toBeNull();

    await deviceA.close();
    await deviceA.delete();
  });
});
