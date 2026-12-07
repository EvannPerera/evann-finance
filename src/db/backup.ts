import { computeTradeFinancials } from '../lib/calculations';
import type {
  AccountFundingAllocation,
  AccountStatus,
  AccountTrade,
  AccountTradeType,
  BackupPayload,
  CodmAccount,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
  OpeningBalance,
  TradeCashMode,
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

function validateAccountRecord(raw: unknown, index: number): CodmAccount & { _hasExplicitCarryingBorrowed: boolean } {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid account at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`Account ${index} missing valid id.`);
  if (!isNonEmptyString(r.remark)) throw new Error(`Account ${index} missing valid remark.`);

  let tradeType: AccountTradeType = 'purchased';
  if (r.tradeType !== undefined) {
    if (r.tradeType !== 'purchased' && r.tradeType !== 'resold' && r.tradeType !== 'trade_in') {
      throw new Error(`Account ${index} has invalid tradeType.`);
    }
    tradeType = r.tradeType;
  }

  if (tradeType === 'trade_in') {
    if (!isNonNegativeSafeInt(r.purchaseAmountMinor)) {
      throw new Error(`Trade-in account ${index} has invalid purchaseAmountMinor.`);
    }
  } else if (!isPositiveSafeInt(r.purchaseAmountMinor)) {
    throw new Error(`Account ${index} has invalid purchaseAmountMinor.`);
  }

  if (!isValidIso(r.purchasedAt)) {
    throw new Error(`Account ${index} has invalid purchasedAt.`);
  }
  if (r.status !== 'unsold' && r.status !== 'sold' && r.status !== 'traded') {
    throw new Error(`Account ${index} has invalid status.`);
  }

  const status = r.status as AccountStatus;

  if (tradeType === 'resold' && status !== 'sold') {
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
  let tradedAt: string | null = null;

  if (status === 'sold') {
    if (!isPositiveSafeInt(r.sellingAmountMinor)) {
      throw new Error(`Sold account ${index} missing valid sellingAmountMinor.`);
    }
    if (!isValidIso(r.soldAt)) {
      throw new Error(`Sold account ${index} missing valid soldAt.`);
    }
    sellingAmountMinor = r.sellingAmountMinor;
    soldAt = new Date(r.soldAt).toISOString();
  } else if (status === 'traded') {
    if (!isValidIso(r.tradedAt)) {
      throw new Error(`Traded account ${index} missing valid tradedAt.`);
    }
    tradedAt = new Date(r.tradedAt).toISOString();
  }

  const tradeChainId = isNonEmptyString(r.tradeChainId) ? r.tradeChainId.trim() : null;
  const sourceTradeId = isNonEmptyString(r.sourceTradeId) ? r.sourceTradeId.trim() : null;

  if (tradeType === 'trade_in' && (!sourceTradeId || !tradeChainId)) {
    throw new Error(`Trade-in account ${index} missing sourceTradeId or tradeChainId.`);
  }
  if (status === 'traded' && !tradeChainId) {
    throw new Error(`Traded account ${index} missing tradeChainId.`);
  }
  if (tradeType === 'resold' && (tradeChainId || sourceTradeId || tradedAt)) {
    throw new Error(`Resold account ${index} cannot belong to a trade chain.`);
  }

  let estimatedValueMinor: number | null = null;
  if (r.estimatedValueMinor !== undefined && r.estimatedValueMinor !== null) {
    if (!isNonNegativeSafeInt(r.estimatedValueMinor)) {
      throw new Error(`Account ${index} has invalid estimatedValueMinor.`);
    }
    estimatedValueMinor = r.estimatedValueMinor;
  }

  let carryingBorrowedMinor = 0;
  const hasExplicitCarryingBorrowed = r.carryingBorrowedMinor !== undefined && r.carryingBorrowedMinor !== null;
  if (hasExplicitCarryingBorrowed) {
    if (
      !isNonNegativeSafeInt(r.carryingBorrowedMinor) ||
      r.carryingBorrowedMinor > r.purchaseAmountMinor
    ) {
      throw new Error(`Account ${index} has invalid carryingBorrowedMinor.`);
    }
    carryingBorrowedMinor = r.carryingBorrowedMinor;
  }

  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    tradeType,
    fundingSource,
    remark: r.remark.trim(),
    purchaseAmountMinor: r.purchaseAmountMinor,
    purchasedAt: new Date(r.purchasedAt).toISOString(),
    status,
    sellingAmountMinor,
    soldAt,
    tradedAt,
    tradeChainId,
    sourceTradeId,
    estimatedValueMinor,
    carryingBorrowedMinor,
    createdAt: isValidIso(r.createdAt) ? new Date(r.createdAt).toISOString() : now,
    updatedAt: isValidIso(r.updatedAt) ? new Date(r.updatedAt).toISOString() : now,
    deletedAt: isValidIso(r.deletedAt) ? new Date(r.deletedAt).toISOString() : null,
    version: typeof r.version === 'number' && r.version >= 1 ? Math.floor(r.version) : 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
    _hasExplicitCarryingBorrowed: hasExplicitCarryingBorrowed,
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

  const tradeId = isNonEmptyString(r.tradeId) ? r.tradeId.trim() : null;
  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    accountId: r.accountId.trim(),
    loanId: r.loanId.trim(),
    tradeId,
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

function validateAccountTradeRecord(raw: unknown, index: number): AccountTrade {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid account trade at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) throw new Error(`Account trade ${index} missing valid id.`);
  if (!isNonEmptyString(r.chainId)) throw new Error(`Account trade ${index} missing valid chainId.`);
  if (!isNonEmptyString(r.operationId)) {
    throw new Error(`Account trade ${index} missing valid operationId.`);
  }
  if (!isNonEmptyString(r.outgoingAccountId) || !isNonEmptyString(r.incomingAccountId)) {
    throw new Error(`Account trade ${index} missing outgoing/incoming account id.`);
  }
  if (r.outgoingAccountId.trim() === r.incomingAccountId.trim()) {
    throw new Error(`Account trade ${index} cannot link an account to itself.`);
  }
  if (
    r.tradeMode !== 'receive_cash' &&
    r.tradeMode !== 'pay_cash' &&
    r.tradeMode !== 'direct_exchange'
  ) {
    throw new Error(`Account trade ${index} has invalid tradeMode.`);
  }
  const tradeMode = r.tradeMode as TradeCashMode;

  if (!isNonNegativeSafeInt(r.outgoingCarryingCostMinor)) {
    throw new Error(`Account trade ${index} has invalid outgoingCarryingCostMinor.`);
  }
  if (!isNonNegativeSafeInt(r.cashReceivedMinor)) {
    throw new Error(`Account trade ${index} has invalid cashReceivedMinor.`);
  }
  if (!isNonNegativeSafeInt(r.cashPaidMinor)) {
    throw new Error(`Account trade ${index} has invalid cashPaidMinor.`);
  }
  if (!isNonNegativeSafeInt(r.incomingCarryingCostMinor)) {
    throw new Error(`Account trade ${index} has invalid incomingCarryingCostMinor.`);
  }
  if (!isNonNegativeSafeInt(r.realizedProfitMinor)) {
    throw new Error(`Account trade ${index} has invalid realizedProfitMinor.`);
  }
  if (
    r.extraFundingSource !== 'personal' &&
    r.extraFundingSource !== 'borrowed' &&
    r.extraFundingSource !== 'mixed'
  ) {
    throw new Error(`Account trade ${index} has invalid extraFundingSource.`);
  }
  if (
    (tradeMode === 'receive_cash' &&
      (r.cashReceivedMinor <= 0 || r.cashPaidMinor !== 0 || r.extraFundingSource !== 'personal')) ||
    (tradeMode === 'pay_cash' && (r.cashPaidMinor <= 0 || r.cashReceivedMinor !== 0)) ||
    (tradeMode === 'direct_exchange' &&
      (r.cashReceivedMinor !== 0 || r.cashPaidMinor !== 0 || r.extraFundingSource !== 'personal'))
  ) {
    throw new Error(`Account trade ${index} mode/cash amounts are inconsistent.`);
  }

  const expectedIncoming = Math.max(
    0,
    r.outgoingCarryingCostMinor + r.cashPaidMinor - r.cashReceivedMinor,
  );
  const expectedRealized = Math.max(
    0,
    r.cashReceivedMinor - r.outgoingCarryingCostMinor - r.cashPaidMinor,
  );
  if (
    r.incomingCarryingCostMinor !== expectedIncoming ||
    r.realizedProfitMinor !== expectedRealized
  ) {
    throw new Error(`Account trade ${index} carrying cost or realized profit does not balance.`);
  }

  let estimatedIncomingValueMinor: number | null = null;
  if (r.estimatedIncomingValueMinor !== undefined && r.estimatedIncomingValueMinor !== null) {
    if (!isNonNegativeSafeInt(r.estimatedIncomingValueMinor)) {
      throw new Error(`Account trade ${index} has invalid estimatedIncomingValueMinor.`);
    }
    estimatedIncomingValueMinor = r.estimatedIncomingValueMinor;
  }

  if (!isValidIso(r.tradedAt)) {
    throw new Error(`Account trade ${index} has invalid tradedAt.`);
  }

  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    chainId: r.chainId.trim(),
    operationId: r.operationId.trim(),
    outgoingAccountId: r.outgoingAccountId.trim(),
    incomingAccountId: r.incomingAccountId.trim(),
    tradeMode,
    outgoingCarryingCostMinor: r.outgoingCarryingCostMinor,
    cashReceivedMinor: r.cashReceivedMinor,
    cashPaidMinor: r.cashPaidMinor,
    incomingCarryingCostMinor: r.incomingCarryingCostMinor,
    realizedProfitMinor: r.realizedProfitMinor,
    extraFundingSource: r.extraFundingSource,
    estimatedIncomingValueMinor,
    notes: typeof r.notes === 'string' ? r.notes.trim() : '',
    tradedAt: new Date(r.tradedAt).toISOString(),
    createdAt: isValidIso(r.createdAt) ? new Date(r.createdAt).toISOString() : now,
    updatedAt: isValidIso(r.updatedAt) ? new Date(r.updatedAt).toISOString() : now,
    deletedAt: isValidIso(r.deletedAt) ? new Date(r.deletedAt).toISOString() : null,
    version: typeof r.version === 'number' && r.version >= 1 ? Math.floor(r.version) : 1,
    syncStatus: 'pending',
    lastSyncedAt: null,
    serverVersion: null,
  };
}

function validateOpeningBalanceRecord(raw: unknown, index: number): OpeningBalance {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid opening balance at index ${index}.`);
  }
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id)) {
    throw new Error(`Opening balance ${index} missing valid id.`);
  }
  if (typeof r.amountMinor !== 'number' || !Number.isSafeInteger(r.amountMinor)) {
    throw new Error(`Opening balance ${index} has invalid amountMinor.`);
  }
  if (!isValidIso(r.effectiveAt)) {
    throw new Error(`Opening balance ${index} has invalid effectiveAt.`);
  }
  let convertedFromType: 'income' | 'expense' | null = null;
  let convertedFromId: string | null = null;
  if (r.convertedFromType !== undefined && r.convertedFromType !== null) {
    if (r.convertedFromType !== 'income' && r.convertedFromType !== 'expense') {
      throw new Error(`Opening balance ${index} has invalid convertedFromType.`);
    }
    if (!isNonEmptyString(r.convertedFromId)) {
      throw new Error(`Opening balance ${index} missing convertedFromId.`);
    }
    convertedFromType = r.convertedFromType;
    convertedFromId = r.convertedFromId.trim();
  } else if (r.convertedFromId !== undefined && r.convertedFromId !== null) {
    throw new Error(`Opening balance ${index} missing convertedFromType.`);
  }

  const now = new Date().toISOString();
  return {
    id: r.id.trim(),
    amountMinor: r.amountMinor,
    effectiveAt: new Date(r.effectiveAt).toISOString(),
    remark: typeof r.remark === 'string' ? r.remark.trim() : '',
    operationId: isNonEmptyString(r.operationId) ? r.operationId.trim() : r.id.trim(),
    convertedFromType,
    convertedFromId,
    conversionReversedAt: isValidIso(r.conversionReversedAt)
      ? new Date(r.conversionReversedAt).toISOString()
      : null,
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
 * Supports schemaVersion 1 (purchased-only), 2 (with reselling), 3 (with loans & funding),
 * 4 (with account trade-ins), and 5 (with opening balances).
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
    obj.schemaVersion !== 3 &&
    obj.schemaVersion !== 4 &&
    obj.schemaVersion !== 5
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

  const parsedAccounts = deduplicateById(
    obj.accounts.map((item, idx) => validateAccountRecord(item, idx)),
  );
  const expenses = deduplicateById(
    obj.expenses.map((item, idx) => validateLedgerRecord(item, 'expense', idx)),
  );
  const otherIncomes = deduplicateById(
    obj.otherIncomes.map((item, idx) => validateLedgerRecord(item, 'income', idx)),
  );

  if (obj.schemaVersion >= 3) {
    if (
      !Array.isArray(obj.loans) ||
      !Array.isArray(obj.loanRepayments) ||
      !Array.isArray(obj.accountFundingAllocations)
    ) {
      throw new Error(
        `v${obj.schemaVersion} backup file is missing loans, repayments, or funding allocations.`,
      );
    }
  }

  if ((obj.schemaVersion === 4 || obj.schemaVersion === 5) && !Array.isArray(obj.accountTrades)) {
    throw new Error(`v${obj.schemaVersion} backup file is missing accountTrades.`);
  }

  if (obj.schemaVersion === 5 && !Array.isArray(obj.openingBalances)) {
    throw new Error('v5 backup file is missing openingBalances.');
  }

  const openingBalances = Array.isArray(obj.openingBalances)
    ? deduplicateById(
        obj.openingBalances.map((item, idx) => validateOpeningBalanceRecord(item, idx)),
      )
    : [];

  const activeOpeningBalances = openingBalances.filter((o) => !o.deletedAt);
  if (activeOpeningBalances.length > 1) {
    throw new Error('Backup file cannot contain more than one active opening balance.');
  }
  for (const ob of activeOpeningBalances) {
    if (ob.convertedFromType === 'income' && ob.convertedFromId) {
      const activeDup = otherIncomes.find((i) => !i.deletedAt && i.id === ob.convertedFromId);
      if (activeDup) {
        throw new Error('Backup contains both an active income record and a converted opening balance for it.');
      }
    }
    if (ob.convertedFromType === 'expense' && ob.convertedFromId) {
      const activeDup = expenses.find((e) => !e.deletedAt && e.id === ob.convertedFromId);
      if (activeDup) {
        throw new Error('Backup contains both an active expense record and a converted opening balance for it.');
      }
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
  const accountTrades = Array.isArray(obj.accountTrades)
    ? deduplicateById(
        obj.accountTrades.map((item, idx) => validateAccountTradeRecord(item, idx)),
      )
    : [];

  // Relational consistency checks across loans, repayments, accounts, allocations, and trades
  const loanMap = new Map(loans.filter((l) => !l.deletedAt).map((l) => [l.id, l]));
  const parsedAccountMap = new Map(
    parsedAccounts.filter((a) => !a.deletedAt).map((a) => [a.id, a]),
  );
  const activeTrades = accountTrades.filter((t) => !t.deletedAt);
  const activeTradeMap = new Map(activeTrades.map((t) => [t.id, t]));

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
  const allocByTrade = new Map<string, number>();
  const seenPairs = new Set<string>();

  for (const alloc of accountFundingAllocations) {
    if (alloc.deletedAt) continue;
    const loan = loanMap.get(alloc.loanId);
    if (!loan) {
      throw new Error(`Allocation ${alloc.id} references missing loan ${alloc.loanId}.`);
    }
    const account = parsedAccountMap.get(alloc.accountId);
    if (!account || account.tradeType === 'resold') {
      throw new Error(`Allocation ${alloc.id} references invalid account ${alloc.accountId}.`);
    }

    if (account.tradeType === 'trade_in') {
      const trade = alloc.tradeId ? activeTradeMap.get(alloc.tradeId) : undefined;
      if (
        !trade ||
        trade.incomingAccountId !== account.id ||
        account.sourceTradeId !== trade.id
      ) {
        throw new Error(`Trade allocation ${alloc.id} references missing or mismatched trade.`);
      }
      if (trade.tradeMode !== 'pay_cash' || trade.cashPaidMinor <= 0) {
        throw new Error(`Trade allocation ${alloc.id} is invalid for a trade without cash paid.`);
      }
      if (new Date(trade.tradedAt).getTime() < new Date(loan.borrowedAt).getTime()) {
        throw new Error(
          `Trade "${account.remark}" date cannot precede loan "${loan.lenderName}" borrowed date.`,
        );
      }
      allocByTrade.set(trade.id, (allocByTrade.get(trade.id) ?? 0) + alloc.amountMinor);
    } else {
      if (alloc.tradeId) {
        throw new Error(`Purchase allocation ${alloc.id} cannot reference a trade record.`);
      }
      if (new Date(account.purchasedAt).getTime() < new Date(loan.borrowedAt).getTime()) {
        throw new Error(
          `Funded account "${account.remark}" purchase date cannot precede loan "${loan.lenderName}" borrowed date.`,
        );
      }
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
    if (account.tradeType === 'purchased' && nextAccAlloc > account.purchaseAmountMinor) {
      throw new Error(`Allocations for account ${account.remark} exceed purchase amount.`);
    }
    allocByAccount.set(alloc.accountId, nextAccAlloc);
  }

  for (const acc of parsedAccountMap.values()) {
    const totalAccAlloc = allocByAccount.get(acc.id) ?? 0;
    if (acc.tradeType === 'purchased') {
      if (acc.fundingSource === 'personal' && totalAccAlloc !== 0) {
        throw new Error(`Personal account "${acc.remark}" cannot have loan allocations.`);
      }
      if (acc.fundingSource === 'borrowed' && totalAccAlloc !== acc.purchaseAmountMinor) {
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

      if (!acc._hasExplicitCarryingBorrowed) {
        acc.carryingBorrowedMinor = totalAccAlloc;
      } else if (acc.carryingBorrowedMinor !== totalAccAlloc) {
        throw new Error(
          `Purchased account "${acc.remark}" carryingBorrowedMinor must equal its loan allocations.`,
        );
      }
    }
  }

  // Trade chain integrity, uniqueness, cycle prevention & Personal-First attribution
  const outgoingTradeByAcc = new Map<string, AccountTrade>();
  const incomingTradeByAcc = new Map<string, AccountTrade>();
  const seenOpIds = new Set<string>();

  for (const trade of activeTrades) {
    if (seenOpIds.has(trade.operationId)) {
      throw new Error(`Duplicate trade operationId ${trade.operationId}.`);
    }
    seenOpIds.add(trade.operationId);

    if (outgoingTradeByAcc.has(trade.outgoingAccountId)) {
      throw new Error(`Account ${trade.outgoingAccountId} has multiple active outgoing trades.`);
    }
    if (incomingTradeByAcc.has(trade.incomingAccountId)) {
      throw new Error(`Account ${trade.incomingAccountId} has multiple active incoming trades.`);
    }
    outgoingTradeByAcc.set(trade.outgoingAccountId, trade);
    incomingTradeByAcc.set(trade.incomingAccountId, trade);

    const outgoing = parsedAccountMap.get(trade.outgoingAccountId);
    const incoming = parsedAccountMap.get(trade.incomingAccountId);
    if (!outgoing || outgoing.tradeType === 'resold') {
      throw new Error(`Trade ${trade.id} references invalid outgoing account.`);
    }
    if (!incoming || incoming.tradeType !== 'trade_in') {
      throw new Error(`Trade ${trade.id} references invalid incoming trade-in account.`);
    }
    if (outgoing.status !== 'traded' || outgoing.tradeChainId !== trade.chainId) {
      throw new Error(`Outgoing account "${outgoing.remark}" status or chainId does not match trade.`);
    }
    if (!outgoing.tradedAt || new Date(outgoing.tradedAt).getTime() !== new Date(trade.tradedAt).getTime()) {
      throw new Error(`Outgoing account "${outgoing.remark}" tradedAt does not match trade date.`);
    }
    if (new Date(trade.tradedAt).getTime() < new Date(outgoing.purchasedAt).getTime()) {
      throw new Error(`Trade date for "${outgoing.remark}" cannot precede acquisition date.`);
    }
    if (outgoing.purchaseAmountMinor !== trade.outgoingCarryingCostMinor) {
      throw new Error(`Outgoing carrying cost snapshot mismatch on "${outgoing.remark}".`);
    }
    if (
      incoming.sourceTradeId !== trade.id ||
      incoming.tradeChainId !== trade.chainId ||
      new Date(incoming.purchasedAt).getTime() !== new Date(trade.tradedAt).getTime() ||
      incoming.purchaseAmountMinor !== trade.incomingCarryingCostMinor
    ) {
      throw new Error(`Incoming trade-in account "${incoming.remark}" does not match trade ${trade.id}.`);
    }

    const extraBorrowed = allocByTrade.get(trade.id) ?? 0;
    if (trade.extraFundingSource === 'personal' && extraBorrowed !== 0) {
      throw new Error(`Trade "${incoming.remark}" personal extra cash cannot have loan allocations.`);
    }
    if (trade.extraFundingSource === 'borrowed' && extraBorrowed !== trade.cashPaidMinor) {
      throw new Error(`Trade "${incoming.remark}" borrowed extra cash must equal total cash paid.`);
    }
    if (
      trade.extraFundingSource === 'mixed' &&
      (extraBorrowed <= 0 || extraBorrowed >= trade.cashPaidMinor)
    ) {
      throw new Error(
        `Trade "${incoming.remark}" mixed extra cash allocations must be between 0 and total cash paid.`,
      );
    }

    const fin = computeTradeFinancials({
      outgoingCarryingCostMinor: outgoing.purchaseAmountMinor,
      outgoingBorrowedMinor: outgoing.carryingBorrowedMinor ?? 0,
      cashReceivedMinor: trade.cashReceivedMinor,
      cashPaidMinor: trade.cashPaidMinor,
      extraBorrowedMinor: extraBorrowed,
    });
    if (
      fin.incomingCarryingCostMinor !== trade.incomingCarryingCostMinor ||
      fin.realizedProfitMinor !== trade.realizedProfitMinor ||
      (incoming.carryingBorrowedMinor ?? 0) !== fin.nextBorrowedMinor ||
      (incoming.fundingSource ?? 'personal') !== fin.nextFundingSource
    ) {
      throw new Error(
        `Trade "${incoming.remark}" carrying cost or capital attribution fails Personal-First verification.`,
      );
    }
  }

  for (const acc of parsedAccountMap.values()) {
    if (acc.status === 'traded' && !outgoingTradeByAcc.has(acc.id)) {
      throw new Error(`Account "${acc.remark}" is marked traded without an active trade record.`);
    }
    if (acc.tradeType === 'trade_in' && !incomingTradeByAcc.has(acc.id)) {
      throw new Error(`Trade-in account "${acc.remark}" is missing its source trade record.`);
    }
  }

  // Detect any cycle in trade chain graph
  for (const startAccId of outgoingTradeByAcc.keys()) {
    const visited = new Set<string>([startAccId]);
    let curr = outgoingTradeByAcc.get(startAccId)?.incomingAccountId;
    while (curr) {
      if (visited.has(curr)) {
        throw new Error('Circular account trade chain detected in backup file.');
      }
      visited.add(curr);
      curr = outgoingTradeByAcc.get(curr)?.incomingAccountId;
    }
  }

  const accounts: CodmAccount[] = parsedAccounts.map((parsedAcc) => {
    const clean: Partial<typeof parsedAcc> = { ...parsedAcc };
    delete clean._hasExplicitCarryingBorrowed;
    return clean as CodmAccount;
  });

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
    accountTrades,
    openingBalances,
  };
}

/**
 * Exports all active (non-deleted) records into a portable JSON backup payload (schemaVersion 5).
 */
export async function exportBackupPayload(
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<BackupPayload> {
  const [
    accounts,
    expenses,
    otherIncomes,
    loans,
    loanRepayments,
    allocations,
    accountTrades,
    openingBalances,
  ] = await Promise.all([
    database.accounts.toArray(),
    database.expenses.toArray(),
    database.otherIncomes.toArray(),
    database.loans.toArray(),
    database.loanRepayments.toArray(),
    database.accountFundingAllocations.toArray(),
    database.accountTrades.toArray(),
    database.openingBalances.toArray(),
  ]);

  const activeAllocs = allocations.filter((al) => !al.deletedAt);
  const allocSumByAccount = new Map<string, number>();
  for (const al of activeAllocs) {
    allocSumByAccount.set(
      al.accountId,
      (allocSumByAccount.get(al.accountId) ?? 0) + al.amountMinor,
    );
  }

  return {
    app: 'EvannFinance',
    schemaVersion: 5,
    exportedAt: new Date().toISOString(),
    currency: 'LKR',
    accounts: accounts
      .filter((a) => !a.deletedAt)
      .map((a) => {
        const tradeType = a.tradeType ?? 'purchased';
        return {
          ...a,
          tradeType,
          fundingSource: a.fundingSource ?? 'personal',
          carryingBorrowedMinor:
            tradeType === 'resold'
              ? 0
              : tradeType === 'purchased'
                ? (allocSumByAccount.get(a.id) ?? 0)
                : (a.carryingBorrowedMinor ?? 0),
          estimatedValueMinor: a.estimatedValueMinor ?? null,
        };
      }),
    expenses: expenses.filter((e) => !e.deletedAt),
    otherIncomes: otherIncomes.filter((i) => !i.deletedAt),
    openingBalances: openingBalances.filter((o) => !o.deletedAt),
    loans: loans.filter((l) => !l.deletedAt),
    loanRepayments: loanRepayments.filter((r) => !r.deletedAt),
    accountFundingAllocations: activeAllocs,
    accountTrades: accountTrades.filter((t) => !t.deletedAt),
  };
}

/**
 * Atomically replaces local records with the validated backup payload.
 * Rejects older backups if newer feature records (loans, trades, or opening balances) exist locally.
 */
export async function importBackupPayload(
  rawJson: string | unknown,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<{
  accounts: number;
  expenses: number;
  otherIncomes: number;
  openingBalances: number;
  loans: number;
  loanRepayments: number;
  accountFundingAllocations: number;
  accountTrades: number;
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
      database.openingBalances,
      database.loans,
      database.loanRepayments,
      database.accountFundingAllocations,
      database.accountTrades,
      database.syncConflicts,
    ],
    async () => {
      if (payload.schemaVersion < 5) {
        const [
          existingAccounts,
          existingLoans,
          existingRepayments,
          existingAllocs,
          existingTrades,
          existingOpeningBalances,
        ] = await Promise.all([
          database.accounts.toArray(),
          database.loans.toArray(),
          database.loanRepayments.toArray(),
          database.accountFundingAllocations.toArray(),
          database.accountTrades.toArray(),
          database.openingBalances.toArray(),
        ]);

        if (payload.schemaVersion < 3) {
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

        if (payload.schemaVersion < 4) {
          const hasActiveTradeRecords =
            existingTrades.some((t) => !t.deletedAt) ||
            existingAccounts.some(
              (a) =>
                !a.deletedAt &&
                (a.tradeType === 'trade_in' || a.status === 'traded'),
            );

          if (hasActiveTradeRecords) {
            throw new Error(
              'This older backup does not contain account trade-in records and cannot overwrite active trade chains.',
            );
          }
        }

        if (existingOpeningBalances.some((o) => !o.deletedAt)) {
          throw new Error(
            'This older backup does not contain opening balance records and cannot overwrite an active opening balance.',
          );
        }
      }

      await database.accounts.clear();
      await database.expenses.clear();
      await database.otherIncomes.clear();
      await database.openingBalances.clear();
      await database.loans.clear();
      await database.loanRepayments.clear();
      await database.accountFundingAllocations.clear();
      await database.accountTrades.clear();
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
      if (payload.openingBalances && payload.openingBalances.length > 0) {
        await database.openingBalances.bulkPut(payload.openingBalances);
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
      if (payload.accountTrades && payload.accountTrades.length > 0) {
        await database.accountTrades.bulkPut(payload.accountTrades);
      }
    },
  );

  return {
    accounts: payload.accounts.filter((a) => !a.deletedAt).length,
    expenses: payload.expenses.filter((e) => !e.deletedAt).length,
    otherIncomes: payload.otherIncomes.filter((i) => !i.deletedAt).length,
    openingBalances: (payload.openingBalances ?? []).filter((o) => !o.deletedAt).length,
    loans: (payload.loans ?? []).filter((l) => !l.deletedAt).length,
    loanRepayments: (payload.loanRepayments ?? []).filter((r) => !r.deletedAt).length,
    accountFundingAllocations: (payload.accountFundingAllocations ?? []).filter(
      (a) => !a.deletedAt,
    ).length,
    accountTrades: (payload.accountTrades ?? []).filter((t) => !t.deletedAt).length,
  };
}
