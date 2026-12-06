import type {
  AccountFundingAllocation,
  AccountTradeType,
  BackupPayload,
  CodmAccount,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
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

function validateDueDate(val: unknown, index: number): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val !== 'string') {
    throw new Error(`Loan ${index} has invalid dueDate.`);
  }
  const trimmed = val.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Loan ${index} has invalid dueDate format.`);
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
    throw new Error(`Loan ${index} has invalid dueDate.`);
  }
  return trimmed;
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

  let fundingSource: FundingSource = 'personal';
  if (r.fundingSource !== undefined) {
    if (
      r.fundingSource !== 'personal' &&
      r.fundingSource !== 'borrowed' &&
      r.fundingSource !== 'mixed'
    ) {
      throw new Error(`Account ${index} has invalid fundingSource.`);
    }
    fundingSource = r.fundingSource;
  }

  if (tradeType === 'resold' && fundingSource !== 'personal') {
    throw new Error(`Resold account ${index} cannot have loan funding.`);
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
    fundingSource,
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

function validateLoanRecord(raw: unknown, index: number): Loan {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid loan at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`Loan ${index} missing valid id.`);
  if (!isNonEmptyString(r.lenderName)) {
    throw new Error(`Loan ${index} missing valid lenderName.`);
  }
  if (!isPositiveSafeInt(r.principalAmountMinor)) {
    throw new Error(`Loan ${index} has invalid principalAmountMinor.`);
  }
  if (!isValidIso(r.borrowedAt)) {
    throw new Error(`Loan ${index} has invalid borrowedAt.`);
  }

  const remark = typeof r.remark === 'string' ? r.remark.trim() : '';
  const dueDate = validateDueDate(r.dueDate, index);
  const now = new Date().toISOString();

  return {
    id: r.id.trim(),
    lenderName: r.lenderName.trim(),
    principalAmountMinor: r.principalAmountMinor,
    remark,
    borrowedAt: new Date(r.borrowedAt).toISOString(),
    dueDate,
    createdAt: isValidIso(r.createdAt) ? new Date(r.createdAt).toISOString() : now,
    updatedAt: isValidIso(r.updatedAt) ? new Date(r.updatedAt).toISOString() : now,
    deletedAt: isValidIso(r.deletedAt) ? new Date(r.deletedAt).toISOString() : null,
    version: typeof r.version === 'number' && r.version >= 1 ? Math.floor(r.version) : 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
}

function isNonNegativeSafeInt(val: unknown): val is number {
  return typeof val === 'number' && Number.isSafeInteger(val) && val >= 0;
}

function validateRepaymentRecord(raw: unknown, index: number): LoanRepayment {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid loan repayment at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`Loan repayment ${index} missing valid id.`);
  if (!isNonEmptyString(r.loanId)) {
    throw new Error(`Loan repayment ${index} missing valid loanId.`);
  }
  if (!isPositiveSafeInt(r.amountMinor)) {
    throw new Error(`Loan repayment ${index} has invalid amountMinor.`);
  }
  if (!isValidIso(r.repaidAt)) {
    throw new Error(`Loan repayment ${index} has invalid repaidAt.`);
  }

  let unusedBorrowedMinor = 0;
  if (r.unusedBorrowedMinor !== undefined) {
    if (!isNonNegativeSafeInt(r.unusedBorrowedMinor)) {
      throw new Error(`Loan repayment ${index} has invalid unusedBorrowedMinor.`);
    }
    unusedBorrowedMinor = r.unusedBorrowedMinor;
  }

  let otherFundsMinor = r.amountMinor - unusedBorrowedMinor;
  if (r.otherFundsMinor !== undefined) {
    if (!isNonNegativeSafeInt(r.otherFundsMinor)) {
      throw new Error(`Loan repayment ${index} has invalid otherFundsMinor.`);
    }
    otherFundsMinor = r.otherFundsMinor;
  }

  if (unusedBorrowedMinor + otherFundsMinor !== r.amountMinor) {
    throw new Error(
      `Loan repayment ${index} split (unused + other) must equal amountMinor.`,
    );
  }

  const remark = typeof r.remark === 'string' ? r.remark.trim() : '';
  const now = new Date().toISOString();

  return {
    id: r.id.trim(),
    loanId: r.loanId.trim(),
    amountMinor: r.amountMinor,
    unusedBorrowedMinor,
    otherFundsMinor,
    remark,
    repaidAt: new Date(r.repaidAt).toISOString(),
    createdAt: isValidIso(r.createdAt) ? new Date(r.createdAt).toISOString() : now,
    updatedAt: isValidIso(r.updatedAt) ? new Date(r.updatedAt).toISOString() : now,
    deletedAt: isValidIso(r.deletedAt) ? new Date(r.deletedAt).toISOString() : null,
    version: typeof r.version === 'number' && r.version >= 1 ? Math.floor(r.version) : 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
}

function validateAllocationRecord(
  raw: unknown,
  index: number,
): AccountFundingAllocation {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid allocation at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`Allocation ${index} missing valid id.`);
  if (!isNonEmptyString(r.accountId)) {
    throw new Error(`Allocation ${index} missing valid accountId.`);
  }
  if (!isNonEmptyString(r.loanId)) {
    throw new Error(`Allocation ${index} missing valid loanId.`);
  }
  if (!isPositiveSafeInt(r.amountMinor)) {
    throw new Error(`Allocation ${index} has invalid amountMinor.`);
  }

  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    accountId: r.accountId.trim(),
    loanId: r.loanId.trim(),
    amountMinor: r.amountMinor,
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
 * Supports schemaVersion 1 (purchased-only), 2 (with reselling), and 3 (with loans & funding).
 */
export function validateBackupPayload(raw: unknown): BackupPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Backup file is not a valid JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.app !== 'EvannFinance') {
    throw new Error('Unrecognized backup file format (expected EvannFinance).');
  }
  if (
    obj.schemaVersion !== 1 &&
    obj.schemaVersion !== 2 &&
    obj.schemaVersion !== 3
  ) {
    throw new Error(`Unsupported backup schema version: ${String(obj.schemaVersion)}.`);
  }
  if (
    !Array.isArray(obj.accounts) ||
    !Array.isArray(obj.expenses) ||
    !Array.isArray(obj.otherIncomes)
  ) {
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

  if (obj.schemaVersion === 3) {
    if (
      !Array.isArray(obj.loans) ||
      !Array.isArray(obj.loanRepayments) ||
      !Array.isArray(obj.accountFundingAllocations)
    ) {
      throw new Error('v3 backup file is missing loans, repayments, or funding allocations.');
    }
  }

  const loans = Array.isArray(obj.loans)
    ? deduplicateById(obj.loans.map((item, idx) => validateLoanRecord(item, idx)))
    : [];
  const loanRepayments = Array.isArray(obj.loanRepayments)
    ? deduplicateById(
        obj.loanRepayments.map((item, idx) => validateRepaymentRecord(item, idx)),
      )
    : [];
  const accountFundingAllocations = Array.isArray(obj.accountFundingAllocations)
    ? deduplicateById(
        obj.accountFundingAllocations.map((item, idx) =>
          validateAllocationRecord(item, idx),
        ),
      )
    : [];

  // Relational consistency checks across loans, repayments, accounts, and allocations
  const loanMap = new Map(loans.filter((l) => !l.deletedAt).map((l) => [l.id, l]));
  const accountMap = new Map(accounts.filter((a) => !a.deletedAt).map((a) => [a.id, a]));

  const repaidByLoan = new Map<string, number>();
  const repaidUnusedByLoan = new Map<string, number>();
  for (const rep of loanRepayments) {
    if (rep.deletedAt) continue;
    const loan = loanMap.get(rep.loanId);
    if (!loan) {
      throw new Error(`Repayment ${rep.id} references missing loan ${rep.loanId}.`);
    }
    if (new Date(rep.repaidAt).getTime() < new Date(loan.borrowedAt).getTime()) {
      throw new Error(`Repayment ${rep.id} date cannot precede loan ${loan.lenderName} borrowed date.`);
    }
    const nextTotal = (repaidByLoan.get(rep.loanId) ?? 0) + rep.amountMinor;
    if (nextTotal > loan.principalAmountMinor) {
      throw new Error(`Repayments for loan ${loan.lenderName} exceed principal amount.`);
    }
    repaidByLoan.set(rep.loanId, nextTotal);

    const nextUnused = (repaidUnusedByLoan.get(rep.loanId) ?? 0) + rep.unusedBorrowedMinor;
    if (nextUnused > loan.principalAmountMinor) {
      throw new Error(
        `Repayments from unused funds for loan ${loan.lenderName} exceed principal amount.`,
      );
    }
    repaidUnusedByLoan.set(rep.loanId, nextUnused);
  }

  const allocByLoan = new Map<string, number>();
  const allocByAccount = new Map<string, number>();
  const seenPairs = new Set<string>();

  for (const alloc of accountFundingAllocations) {
    if (alloc.deletedAt) continue;
    const loan = loanMap.get(alloc.loanId);
    if (!loan) {
      throw new Error(`Allocation ${alloc.id} references missing loan ${alloc.loanId}.`);
    }
    const account = accountMap.get(alloc.accountId);
    if (!account || account.tradeType === 'resold') {
      throw new Error(`Allocation ${alloc.id} references invalid account ${alloc.accountId}.`);
    }
    if (new Date(account.purchasedAt).getTime() < new Date(loan.borrowedAt).getTime()) {
      throw new Error(
        `Funded account "${account.remark}" purchase date cannot precede loan "${loan.lenderName}" borrowed date.`,
      );
    }
    const pairKey = `${alloc.accountId}:${alloc.loanId}`;
    if (seenPairs.has(pairKey)) {
      throw new Error(`Duplicate funding allocation for account ${alloc.accountId} and loan ${alloc.loanId}.`);
    }
    seenPairs.add(pairKey);

    const nextLoanAlloc = (allocByLoan.get(alloc.loanId) ?? 0) + alloc.amountMinor;
    const loanUnusedRepaid = repaidUnusedByLoan.get(alloc.loanId) ?? 0;
    if (nextLoanAlloc + loanUnusedRepaid > loan.principalAmountMinor) {
      throw new Error(
        `Allocations plus unused-fund repayments for loan ${loan.lenderName} exceed principal amount.`,
      );
    }
    allocByLoan.set(alloc.loanId, nextLoanAlloc);

    const nextAccAlloc = (allocByAccount.get(alloc.accountId) ?? 0) + alloc.amountMinor;
    if (nextAccAlloc > account.purchaseAmountMinor) {
      throw new Error(`Allocations for account ${account.remark} exceed purchase amount.`);
    }
    allocByAccount.set(alloc.accountId, nextAccAlloc);
  }

  for (const acc of accountMap.values()) {
    const totalAccAlloc = allocByAccount.get(acc.id) ?? 0;
    if (acc.fundingSource === 'personal' && totalAccAlloc !== 0) {
      throw new Error(`Personal account "${acc.remark}" cannot have loan allocations.`);
    }
    if (
      acc.fundingSource === 'borrowed' &&
      totalAccAlloc !== acc.purchaseAmountMinor
    ) {
      throw new Error(
        `Borrowed account "${acc.remark}" allocations must equal full purchase price.`,
      );
    }
    if (
      acc.fundingSource === 'mixed' &&
      (totalAccAlloc <= 0 || totalAccAlloc >= acc.purchaseAmountMinor)
    ) {
      throw new Error(
        `Mixed account "${acc.remark}" allocations must be strictly between 0 and purchase price.`,
      );
    }
  }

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
    loans,
    loanRepayments,
    accountFundingAllocations,
  };
}

/**
 * Exports all active (non-deleted) records into a portable JSON backup payload (schemaVersion 3).
 */
export async function exportBackupPayload(
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<BackupPayload> {
  const [accounts, expenses, otherIncomes, loans, loanRepayments, allocations] =
    await Promise.all([
      database.accounts.toArray(),
      database.expenses.toArray(),
      database.otherIncomes.toArray(),
      database.loans.toArray(),
      database.loanRepayments.toArray(),
      database.accountFundingAllocations.toArray(),
    ]);

  return {
    app: 'EvannFinance',
    schemaVersion: 3,
    exportedAt: new Date().toISOString(),
    currency: 'LKR',
    accounts: accounts
      .filter((a) => !a.deletedAt)
      .map((a) => ({
        ...a,
        tradeType: a.tradeType ?? 'purchased',
        fundingSource: a.fundingSource ?? 'personal',
      })),
    expenses: expenses.filter((e) => !e.deletedAt),
    otherIncomes: otherIncomes.filter((i) => !i.deletedAt),
    loans: loans.filter((l) => !l.deletedAt),
    loanRepayments: loanRepayments.filter((r) => !r.deletedAt),
    accountFundingAllocations: allocations.filter((al) => !al.deletedAt),
  };
}

/**
 * Atomically replaces local records with the validated backup payload.
 * Rejects older (schemaVersion 1 or 2) backups if the device already holds loan-related records,
 * preventing accidental silent erasure or corruption of loans, repayments, or loan-funded purchases.
 */
export async function importBackupPayload(
  rawJson: string | unknown,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<{
  accounts: number;
  expenses: number;
  otherIncomes: number;
  loans: number;
  loanRepayments: number;
  accountFundingAllocations: number;
}> {
  const parsed: unknown =
    typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const payload = validateBackupPayload(parsed);

  await database.transaction(
    'rw',
    [
      database.accounts,
      database.expenses,
      database.otherIncomes,
      database.loans,
      database.loanRepayments,
      database.accountFundingAllocations,
      database.syncConflicts,
    ],
    async () => {
      if (payload.schemaVersion < 3) {
        const [existingAccounts, existingLoans, existingRepayments, existingAllocs] =
          await Promise.all([
            database.accounts.toArray(),
            database.loans.toArray(),
            database.loanRepayments.toArray(),
            database.accountFundingAllocations.toArray(),
          ]);

        const hasActiveLoanRecords =
          existingLoans.some((l) => !l.deletedAt) ||
          existingRepayments.some((r) => !r.deletedAt) ||
          existingAllocs.some((a) => !a.deletedAt) ||
          existingAccounts.some(
            (a) => !a.deletedAt && (a.fundingSource ?? 'personal') !== 'personal',
          );

        if (hasActiveLoanRecords) {
          throw new Error(
            'This older backup (v1/v2) does not contain loan records and cannot overwrite newer loan or loan-funded account data.',
          );
        }
      }

      await database.accounts.clear();
      await database.expenses.clear();
      await database.otherIncomes.clear();
      await database.loans.clear();
      await database.loanRepayments.clear();
      await database.accountFundingAllocations.clear();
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
      if (payload.loans && payload.loans.length > 0) {
        await database.loans.bulkPut(payload.loans);
      }
      if (payload.loanRepayments && payload.loanRepayments.length > 0) {
        await database.loanRepayments.bulkPut(payload.loanRepayments);
      }
      if (
        payload.accountFundingAllocations &&
        payload.accountFundingAllocations.length > 0
      ) {
        await database.accountFundingAllocations.bulkPut(
          payload.accountFundingAllocations,
        );
      }
    },
  );

  return {
    accounts: payload.accounts.filter((a) => !a.deletedAt).length,
    expenses: payload.expenses.filter((e) => !e.deletedAt).length,
    otherIncomes: payload.otherIncomes.filter((i) => !i.deletedAt).length,
    loans: (payload.loans ?? []).filter((l) => !l.deletedAt).length,
    loanRepayments: (payload.loanRepayments ?? []).filter((r) => !r.deletedAt).length,
    accountFundingAllocations: (payload.accountFundingAllocations ?? []).filter(
      (a) => !a.deletedAt,
    ).length,
  };
}
