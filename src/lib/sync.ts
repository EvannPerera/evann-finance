import type { SupabaseClient } from '@supabase/supabase-js';
import type { Table } from 'dexie';
import { generateRecordId, getActiveDatabase, type EvannFinanceDB } from '../db/database';
import type {
  AccountFundingAllocation,
  AccountStatus,
  AccountTrade,
  AccountTradeType,
  BaseRecord,
  CodmAccount,
  EntityType,
  Expense,
  FundingSource,
  Loan,
  LoanRepayment,
  OpeningBalance,
  OtherIncome,
  SyncConflict,
  SyncEntityRecord,
  TradeCashMode,
} from '../types/finance';

export interface RemoteDataset {
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
  openingBalances?: OpeningBalance[];
  loans: Loan[];
  loanRepayments: LoanRepayment[];
  accountFundingAllocations: AccountFundingAllocation[];
  accountTrades?: AccountTrade[];
}

export interface ExecuteAccountTradeRemoteResult {
  reconciled: boolean;
  alreadyApplied: boolean;
  trade: AccountTrade;
  outgoingAccount: CodmAccount;
  incomingAccount: CodmAccount;
  allocations: AccountFundingAllocation[];
}

export interface UndoAccountTradeRemoteResult {
  alreadyUndone: boolean;
  trade: AccountTrade;
  outgoingAccount: CodmAccount;
  incomingAccount: CodmAccount;
}

export interface UpdateAccountTradeMetadataRemoteResult {
  trade: AccountTrade;
  incomingAccount: CodmAccount;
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
  executeAccountTrade?(
    userId: string,
    params: {
      trade: AccountTrade;
      outgoingAccount: CodmAccount;
      incomingAccount: CodmAccount;
      extraAllocations: AccountFundingAllocation[];
    },
  ): Promise<ExecuteAccountTradeRemoteResult>;
  undoAccountTrade?(
    userId: string,
    params: {
      trade: AccountTrade;
      outgoingAccount: CodmAccount;
      incomingAccount: CodmAccount;
    },
  ): Promise<UndoAccountTradeRemoteResult>;
  updateAccountTradeMetadata?(
    userId: string,
    params: {
      trade: AccountTrade;
    },
  ): Promise<UpdateAccountTradeMetadataRemoteResult>;
  upsertOpeningBalance?(
    userId: string,
    record: OpeningBalance,
  ): Promise<OpeningBalance>;
  convertToOpeningBalance?(
    userId: string,
    params: {
      openingBalance: OpeningBalance;
      sourceRecord?: OtherIncome | Expense;
    },
  ): Promise<{
    openingBalance: OpeningBalance;
    sourceRecord?: OtherIncome | Expense;
  }>;
  deleteOpeningBalance?(
    userId: string,
    record: OpeningBalance,
  ): Promise<OpeningBalance>;
  reverseOpeningBalanceConversion?(
    userId: string,
    params: {
      openingBalance: OpeningBalance;
    },
  ): Promise<{
    openingBalance: OpeningBalance;
    sourceRecord?: OtherIncome | Expense;
  }>;
}

interface AccountRow {
  id: string;
  user_id: string;
  trade_type?: string | null;
  funding_source?: string | null;
  remark: string;
  purchase_amount_minor: number;
  purchased_at: string;
  status: AccountStatus;
  selling_amount_minor: number | null;
  sold_at: string | null;
  traded_at?: string | null;
  trade_chain_id?: string | null;
  source_trade_id?: string | null;
  estimated_value_minor?: number | null;
  carrying_borrowed_minor?: number | null;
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
  trade_id?: string | null;
  amount_minor: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
}

interface AccountTradeRow {
  id: string;
  user_id: string;
  chain_id: string;
  operation_id: string;
  outgoing_account_id: string;
  incoming_account_id: string;
  trade_mode: TradeCashMode;
  outgoing_carrying_cost_minor: number;
  cash_received_minor: number;
  cash_paid_minor: number;
  incoming_carrying_cost_minor: number;
  realized_profit_minor: number;
  extra_funding_source: FundingSource;
  estimated_incoming_value_minor: number | null;
  notes: string;
  traded_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
}

interface OpeningBalanceRow {
  id: string;
  user_id: string;
  amount_minor: number;
  effective_at: string;
  remark: string;
  operation_id: string;
  converted_from_type: 'income' | 'expense' | null;
  converted_from_id: string | null;
  conversion_reversed_at?: string | null;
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
  if (raw === 'trade_in') return 'trade_in';
  return null;
}

function parseFundingSource(raw: string | null | undefined): FundingSource | null {
  if (raw === undefined || raw === null || raw === 'personal') return 'personal';
  if (raw === 'borrowed' || raw === 'mixed') return raw;
  return null;
}

function makeWriteToken(): string {
  return `v4:${generateRecordId()}`;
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
    tradedAt: normalizeNullableIso(row.traded_at ?? null),
    tradeChainId: row.trade_chain_id ?? null,
    sourceTradeId: row.source_trade_id ?? null,
    estimatedValueMinor:
      row.estimated_value_minor === undefined || row.estimated_value_minor === null
        ? null
        : Number(row.estimated_value_minor),
    carryingBorrowedMinor: Number(row.carrying_borrowed_minor ?? 0),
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
    tradeId: row.trade_id ?? null,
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

function fromAccountTradeRow(row: AccountTradeRow): AccountTrade {
  return {
    id: row.id,
    chainId: row.chain_id,
    operationId: row.operation_id,
    outgoingAccountId: row.outgoing_account_id,
    incomingAccountId: row.incoming_account_id,
    tradeMode: row.trade_mode,
    outgoingCarryingCostMinor: Number(row.outgoing_carrying_cost_minor),
    cashReceivedMinor: Number(row.cash_received_minor),
    cashPaidMinor: Number(row.cash_paid_minor),
    incomingCarryingCostMinor: Number(row.incoming_carrying_cost_minor),
    realizedProfitMinor: Number(row.realized_profit_minor),
    extraFundingSource: parseFundingSource(row.extra_funding_source) ?? 'personal',
    estimatedIncomingValueMinor:
      row.estimated_incoming_value_minor === null
        ? null
        : Number(row.estimated_incoming_value_minor),
    notes: row.notes ?? '',
    tradedAt: normalizeIso(row.traded_at),
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
    deletedAt: normalizeNullableIso(row.deleted_at),
    version: Number(row.version),
    syncStatus: 'synced',
    lastSyncedAt: new Date().toISOString(),
    serverVersion: Number(row.version),
  };
}

function fromOpeningBalanceRow(row: OpeningBalanceRow): OpeningBalance {
  return {
    id: row.id,
    amountMinor: Number(row.amount_minor),
    effectiveAt: normalizeIso(row.effective_at),
    remark: row.remark ?? '',
    operationId: row.operation_id,
    convertedFromType: row.converted_from_type ?? null,
    convertedFromId: row.converted_from_id ?? null,
    conversionReversedAt: normalizeNullableIso(row.conversion_reversed_at ?? null),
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
      const [accRes, expRes, incRes, obRes, loanRes, repRes, allocRes, tradeRes] =
        await Promise.all([
          client.from('codm_accounts').select('*').eq('user_id', userId),
          client.from('expenses').select('*').eq('user_id', userId),
          client.from('other_incomes').select('*').eq('user_id', userId),
          client.from('opening_balances').select('*').eq('user_id', userId),
          client.from('loans').select('*').eq('user_id', userId),
          client.from('loan_repayments').select('*').eq('user_id', userId),
          client.from('account_funding_allocations').select('*').eq('user_id', userId),
          client.from('account_trades').select('*').eq('user_id', userId),
        ]);

      if (accRes.error) throw new Error(accRes.error.message);
      if (expRes.error) throw new Error(expRes.error.message);
      if (incRes.error) throw new Error(incRes.error.message);
      if (obRes.error) throw new Error(obRes.error.message);
      if (loanRes.error) throw new Error(loanRes.error.message);
      if (repRes.error) throw new Error(repRes.error.message);
      if (allocRes.error) throw new Error(allocRes.error.message);
      if (tradeRes.error) throw new Error(tradeRes.error.message);

      const accounts = ((accRes.data ?? []) as AccountRow[])
        .map(fromAccountRow)
        .filter((a): a is CodmAccount => a !== null);

      return {
        accounts,
        expenses: ((expRes.data ?? []) as LedgerRow[]).map(fromLedgerRow),
        otherIncomes: ((incRes.data ?? []) as LedgerRow[]).map(fromLedgerRow),
        openingBalances: ((obRes.data ?? []) as OpeningBalanceRow[]).map(
          fromOpeningBalanceRow,
        ),
        loans: ((loanRes.data ?? []) as LoanRow[]).map(fromLoanRow),
        loanRepayments: ((repRes.data ?? []) as LoanRepaymentRow[]).map(
          fromLoanRepaymentRow,
        ),
        accountFundingAllocations: (
          (allocRes.data ?? []) as AccountFundingAllocationRow[]
        ).map(fromAllocationRow),
        accountTrades: ((tradeRes.data ?? []) as AccountTradeRow[]).map(
          fromAccountTradeRow,
        ),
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
          p_carrying_borrowed_minor: record.carryingBorrowedMinor ?? 0,
          p_estimated_value_minor: record.estimatedValueMinor ?? null,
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

    async executeAccountTrade(
      _userId: string,
      params: {
        trade: AccountTrade;
        outgoingAccount: CodmAccount;
        incomingAccount: CodmAccount;
        extraAllocations: AccountFundingAllocation[];
      },
    ): Promise<ExecuteAccountTradeRemoteResult> {
      const { trade, outgoingAccount, incomingAccount, extraAllocations } = params;
      const cashAmount =
        trade.tradeMode === 'receive_cash'
          ? trade.cashReceivedMinor
          : trade.tradeMode === 'pay_cash'
            ? trade.cashPaidMinor
            : 0;

      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_execute_account_trade', {
          p_trade_id: trade.id,
          p_operation_id: trade.operationId,
          p_chain_id: trade.chainId,
          p_outgoing_account_id: trade.outgoingAccountId,
          p_incoming_account_id: trade.incomingAccountId,
          p_incoming_remark: incomingAccount.remark,
          p_trade_mode: trade.tradeMode,
          p_cash_amount_minor: cashAmount,
          p_extra_funding_source: trade.extraFundingSource,
          p_estimated_incoming_value_minor: trade.estimatedIncomingValueMinor ?? null,
          p_notes: trade.notes ?? '',
          p_traded_at: trade.tradedAt,
          p_expected_outgoing_version: outgoingAccount.serverVersion,
          p_sync_write_token: makeWriteToken(),
          p_extra_allocations: extraAllocations.map((a) => ({
            id: a.id,
            loan_id: a.loanId,
            amount_minor: a.amountMinor,
            created_at: a.createdAt,
            updated_at: a.updatedAt,
          })),
        }),
      );

      const res = data as {
        reconciled: boolean;
        already_applied: boolean;
        trade: AccountTradeRow;
        outgoing_account: AccountRow;
        incoming_account: AccountRow;
        allocations: AccountFundingAllocationRow[];
      };

      const mappedOut = fromAccountRow(res.outgoing_account);
      const mappedIn = fromAccountRow(res.incoming_account);
      if (!mappedOut || !mappedIn) {
        throw new Error('Server returned unrecognized account row from trade RPC.');
      }

      return {
        reconciled: Boolean(res.reconciled),
        alreadyApplied: Boolean(res.already_applied),
        trade: fromAccountTradeRow(res.trade),
        outgoingAccount: mappedOut,
        incomingAccount: mappedIn,
        allocations: (res.allocations ?? []).map(fromAllocationRow),
      };
    },

    async undoAccountTrade(
      _userId: string,
      params: {
        trade: AccountTrade;
        outgoingAccount: CodmAccount;
        incomingAccount: CodmAccount;
      },
    ): Promise<UndoAccountTradeRemoteResult> {
      const { trade, outgoingAccount, incomingAccount } = params;
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_undo_account_trade', {
          p_trade_id: trade.id,
          p_expected_trade_version: trade.serverVersion,
          p_expected_outgoing_version: outgoingAccount.serverVersion,
          p_expected_incoming_version: incomingAccount.serverVersion,
          p_undone_at: trade.deletedAt ?? new Date().toISOString(),
          p_sync_write_token: makeWriteToken(),
        }),
      );

      const res = data as {
        already_undone: boolean;
        trade: AccountTradeRow;
        outgoing_account: AccountRow;
        incoming_account: AccountRow;
      };

      const mappedOut = fromAccountRow(res.outgoing_account);
      const mappedIn = fromAccountRow(res.incoming_account);
      if (!mappedOut || !mappedIn) {
        throw new Error('Server returned unrecognized account row from undo trade RPC.');
      }

      return {
        alreadyUndone: Boolean(res.already_undone),
        trade: fromAccountTradeRow(res.trade),
        outgoingAccount: mappedOut,
        incomingAccount: mappedIn,
      };
    },

    async updateAccountTradeMetadata(
      _userId: string,
      params: {
        trade: AccountTrade;
      },
    ): Promise<UpdateAccountTradeMetadataRemoteResult> {
      const { trade } = params;
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_update_account_trade_metadata', {
          p_trade_id: trade.id,
          p_notes: trade.notes ?? '',
          p_estimated_incoming_value_minor: trade.estimatedIncomingValueMinor ?? null,
          p_updated_at: trade.updatedAt,
          p_expected_trade_version: trade.serverVersion,
          p_sync_write_token: makeWriteToken(),
        }),
      );

      const res = data as {
        trade: AccountTradeRow;
        incoming_account: AccountRow;
      };
      const mappedIn = fromAccountRow(res.incoming_account);
      if (!mappedIn) {
        throw new Error('Server returned unrecognized incoming account from metadata RPC.');
      }

      return {
        trade: fromAccountTradeRow(res.trade),
        incomingAccount: mappedIn,
      };
    },

    async upsertOpeningBalance(
      _userId: string,
      record: OpeningBalance,
    ): Promise<OpeningBalance> {
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_upsert_opening_balance', {
          p_id: record.id,
          p_amount_minor: record.amountMinor,
          p_effective_at: record.effectiveAt,
          p_remark: record.remark ?? '',
          p_operation_id: record.operationId,
          p_created_at: record.createdAt,
          p_updated_at: record.updatedAt,
          p_expected_server_version: record.serverVersion,
        }),
      );
      const res = data as { opening_balance: OpeningBalanceRow };
      return fromOpeningBalanceRow(res.opening_balance);
    },

    async convertToOpeningBalance(
      _userId: string,
      params: {
        openingBalance: OpeningBalance;
        sourceRecord?: OtherIncome | Expense;
      },
    ): Promise<{
      openingBalance: OpeningBalance;
      sourceRecord?: OtherIncome | Expense;
    }> {
      const { openingBalance, sourceRecord } = params;
      if (!openingBalance.convertedFromType || !openingBalance.convertedFromId) {
        throw new Error('Opening balance conversion missing source reference.');
      }
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_convert_to_opening_balance', {
          p_id: openingBalance.id,
          p_source_type: openingBalance.convertedFromType,
          p_source_id: openingBalance.convertedFromId,
          p_amount_minor: openingBalance.amountMinor,
          p_effective_at: openingBalance.effectiveAt,
          p_remark: openingBalance.remark ?? '',
          p_operation_id: openingBalance.operationId,
          p_created_at: openingBalance.createdAt,
          p_updated_at: openingBalance.updatedAt,
          p_expected_source_version: sourceRecord?.serverVersion ?? null,
          p_source_remark: sourceRecord?.remark ?? null,
          p_source_amount_minor: sourceRecord?.amountMinor ?? null,
          p_source_occurred_at: sourceRecord?.occurredAt ?? null,
        }),
      );
      const res = data as {
        opening_balance: OpeningBalanceRow;
        source_record?: LedgerRow | null;
      };
      return {
        openingBalance: fromOpeningBalanceRow(res.opening_balance),
        sourceRecord: res.source_record ? fromLedgerRow(res.source_record) : undefined,
      };
    },

    async deleteOpeningBalance(
      _userId: string,
      record: OpeningBalance,
    ): Promise<OpeningBalance> {
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_delete_opening_balance', {
          p_id: record.id,
          p_operation_id: record.operationId,
          p_deleted_at: record.deletedAt,
          p_expected_server_version: record.serverVersion,
        }),
      );
      const res = data as { opening_balance: OpeningBalanceRow };
      return fromOpeningBalanceRow(res.opening_balance);
    },

    async reverseOpeningBalanceConversion(
      _userId: string,
      params: { openingBalance: OpeningBalance },
    ): Promise<{
      openingBalance: OpeningBalance;
      sourceRecord?: OtherIncome | Expense;
    }> {
      const { openingBalance } = params;
      const data = await withTransientLockRetry(async () =>
        client.rpc('sync_reverse_opening_balance_conversion', {
          p_id: openingBalance.id,
          p_operation_id: openingBalance.operationId,
          p_reversed_at: openingBalance.conversionReversedAt ?? openingBalance.deletedAt,
          p_expected_server_version: openingBalance.serverVersion,
        }),
      );
      const res = data as {
        opening_balance: OpeningBalanceRow;
        source_record?: LedgerRow | null;
      };
      return {
        openingBalance: fromOpeningBalanceRow(res.opening_balance),
        sourceRecord: res.source_record ? fromLedgerRow(res.source_record) : undefined,
      };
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
    sameTimestamp(a.tradedAt ?? null, b.tradedAt ?? null) &&
    (a.tradeChainId ?? null) === (b.tradeChainId ?? null) &&
    (a.sourceTradeId ?? null) === (b.sourceTradeId ?? null) &&
    (a.estimatedValueMinor ?? null) === (b.estimatedValueMinor ?? null) &&
    (a.carryingBorrowedMinor ?? 0) === (b.carryingBorrowedMinor ?? 0) &&
    sameTimestamp(a.deletedAt, b.deletedAt)
  );
}

function accountTradesEqual(a: AccountTrade, b: AccountTrade): boolean {
  return (
    a.chainId === b.chainId &&
    a.operationId === b.operationId &&
    a.outgoingAccountId === b.outgoingAccountId &&
    a.incomingAccountId === b.incomingAccountId &&
    a.tradeMode === b.tradeMode &&
    a.outgoingCarryingCostMinor === b.outgoingCarryingCostMinor &&
    a.cashReceivedMinor === b.cashReceivedMinor &&
    a.cashPaidMinor === b.cashPaidMinor &&
    a.incomingCarryingCostMinor === b.incomingCarryingCostMinor &&
    a.realizedProfitMinor === b.realizedProfitMinor &&
    a.extraFundingSource === b.extraFundingSource &&
    (a.estimatedIncomingValueMinor ?? null) === (b.estimatedIncomingValueMinor ?? null) &&
    (a.notes ?? '') === (b.notes ?? '') &&
    sameTimestamp(a.tradedAt, b.tradedAt) &&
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

function openingBalancesEqual(a: OpeningBalance, b: OpeningBalance): boolean {
  return (
    a.amountMinor === b.amountMinor &&
    sameTimestamp(a.effectiveAt, b.effectiveAt) &&
    (a.remark ?? '') === (b.remark ?? '') &&
    (a.convertedFromType ?? null) === (b.convertedFromType ?? null) &&
    (a.convertedFromId ?? null) === (b.convertedFromId ?? null) &&
    sameTimestamp(a.conversionReversedAt ?? null, b.conversionReversedAt ?? null) &&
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
      // Pass 1 only processes existing non-trade remote accounts whose update/deletion RELEASES loan capacity
      if (!local || !remote || local.syncStatus === 'conflict') continue;
      if (local.tradeType === 'trade_in' || local.status === 'traded') continue;
      if (remote.tradeType === 'trade_in' || remote.status === 'traded') continue;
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

function topologicalSortPendingTrades(trades: AccountTrade[]): AccountTrade[] {
  const byTime = [...trades].sort(
    (a, b) => new Date(a.tradedAt).getTime() - new Date(b.tradedAt).getTime(),
  );
  const incomingToTrade = new Map(byTime.map((t) => [t.incomingAccountId, t]));
  const visited = new Set<string>();
  const ordered: AccountTrade[] = [];

  const visit = (trade: AccountTrade) => {
    if (visited.has(trade.id)) return;
    const parent = incomingToTrade.get(trade.outgoingAccountId);
    if (parent && !visited.has(parent.id)) {
      visit(parent);
    }
    visited.add(trade.id);
    ordered.push(trade);
  };

  for (const t of byTime) {
    visit(t);
  }
  return ordered;
}

/**
 * Reconciles operationId-matched trades already committed remotely and pushes pending trade undos
 * in reverse chronological/topological order so loan capacity & chain locks release cleanly.
 */
async function reconcileAndPushPendingTradeUndos(
  userId: string,
  adapter: RemoteSyncAdapter,
  remoteTrades: AccountTrade[],
  remoteAccounts: CodmAccount[],
  remoteAllocs: AccountFundingAllocation[],
  database: EvannFinanceDB,
  now: string,
): Promise<{
  pushed: number;
  conflicts: number;
  protectedAccountIds: Set<string>;
  errors: string[];
}> {
  const localTrades = await database.accountTrades.toArray();
  const remoteByOpId = new Map(remoteTrades.map((t) => [t.operationId, t]));
  const remoteById = new Map(remoteTrades.map((t) => [t.id, t]));
  const remoteAccMap = new Map(remoteAccounts.map((a) => [a.id, a]));
  const remoteAllocsByTrade = new Map<string, AccountFundingAllocation[]>();
  for (const al of remoteAllocs) {
    if (al.deletedAt || !al.tradeId) continue;
    const list = remoteAllocsByTrade.get(al.tradeId) ?? [];
    list.push(al);
    remoteAllocsByTrade.set(al.tradeId, list);
  }

  let pushed = 0;
  let conflicts = 0;
  const protectedAccountIds = new Set<string>();
  const errors: string[] = [];

  // 1. Reconcile any pending trade whose operationId already succeeded on the server (retry recovery)
  for (const localTrade of localTrades) {
    if (localTrade.syncStatus === 'conflict') {
      protectedAccountIds.add(localTrade.outgoingAccountId);
      protectedAccountIds.add(localTrade.incomingAccountId);
      continue;
    }

    const matchedRemote =
      remoteByOpId.get(localTrade.operationId) ?? remoteById.get(localTrade.id);

    // Offline-only create + offline-only undo -> purge locally without hitting remote RPC
    if (localTrade.deletedAt !== null && !matchedRemote && localTrade.serverVersion === null) {
      await database.transaction(
        'rw',
        [database.accountTrades, database.accounts, database.accountFundingAllocations],
        async () => {
          await database.accountTrades.delete(localTrade.id);
          const localIn = await database.accounts.get(localTrade.incomingAccountId);
          if (localIn && localIn.serverVersion === null) {
            await database.accounts.delete(localIn.id);
          }
          const allocs = await database.accountFundingAllocations
            .where('tradeId')
            .equals(localTrade.id)
            .toArray();
          for (const al of allocs) {
            if (al.serverVersion === null) {
              await database.accountFundingAllocations.delete(al.id);
            }
          }
        },
      );
      continue;
    }

    if (
      matchedRemote &&
      localTrade.syncStatus === 'pending' &&
      localTrade.serverVersion === null
    ) {
      if (matchedRemote.deletedAt !== null && localTrade.deletedAt === null) {
        const conflictRecord: SyncConflict = {
          id: `account_trade:${localTrade.id}`,
          entityType: 'account_trade',
          entityId: localTrade.id,
          localRecord: localTrade,
          remoteRecord: matchedRemote,
          detectedAt: now,
          reason: 'This trade was already undone on the cloud and cannot be reactivated.',
        };
        await database.transaction(
          'rw',
          [database.accountTrades, database.syncConflicts],
          async () => {
            await database.accountTrades.put({ ...localTrade, syncStatus: 'conflict' });
            await database.syncConflicts.put(conflictRecord);
          },
        );
        protectedAccountIds.add(localTrade.outgoingAccountId);
        protectedAccountIds.add(localTrade.incomingAccountId);
        conflicts += 1;
        continue;
      }

      const remOut = remoteAccMap.get(matchedRemote.outgoingAccountId);
      const remIn = remoteAccMap.get(matchedRemote.incomingAccountId);
      const remTradeAllocs = remoteAllocsByTrade.get(matchedRemote.id) ?? [];
      await database.transaction(
        'rw',
        [database.accountTrades, database.accounts, database.accountFundingAllocations],
        async () => {
          const sameMetadata =
            (localTrade.notes ?? '') === (matchedRemote.notes ?? '') &&
            (localTrade.estimatedIncomingValueMinor ?? null) ===
              (matchedRemote.estimatedIncomingValueMinor ?? null);

          await database.accountTrades.put({
            ...localTrade,
            id: matchedRemote.id,
            chainId: matchedRemote.chainId,
            version: Math.max(localTrade.version, matchedRemote.version),
            serverVersion: matchedRemote.version,
            syncStatus:
              localTrade.deletedAt === null &&
              matchedRemote.deletedAt === null &&
              sameMetadata
                ? 'synced'
                : localTrade.deletedAt !== null && matchedRemote.deletedAt !== null
                  ? 'synced'
                  : 'pending',
            lastSyncedAt: now,
          });

          if (remOut) {
            const locOut = await database.accounts.get(remOut.id);
            if (locOut) {
              const outClean = accountsEqual(locOut, remOut);
              await database.accounts.put({
                ...(outClean ? remOut : locOut),
                version: Math.max(locOut.version, remOut.version),
                serverVersion: remOut.version,
                syncStatus: outClean ? 'synced' : locOut.syncStatus,
                lastSyncedAt: now,
              });
            }
          }

          if (remIn) {
            const locIn = await database.accounts.get(remIn.id);
            if (locIn) {
              const inClean = accountsEqual(locIn, remIn);
              await database.accounts.put({
                ...(inClean ? remIn : locIn),
                version: Math.max(locIn.version, remIn.version),
                serverVersion: remIn.version,
                syncStatus: inClean ? 'synced' : locIn.syncStatus,
                lastSyncedAt: now,
              });
            }
          }

          for (const remAl of remTradeAllocs) {
            await database.accountFundingAllocations.put({
              ...remAl,
              syncStatus: 'synced',
              serverVersion: remAl.version,
              lastSyncedAt: now,
            });
          }
        },
      );
    }
  }

  // 2. Push pending trade undos in reverse order (newest step first)
  const freshTrades = await database.accountTrades.toArray();
  const pendingUndos = topologicalSortPendingTrades(
    freshTrades.filter(
      (t) =>
        t.deletedAt !== null &&
        t.syncStatus === 'pending' &&
        t.serverVersion !== null,
    ),
  ).reverse();

  for (const undoTrade of pendingUndos) {
    const remTrade = remoteById.get(undoTrade.id);
    if (!remTrade || remTrade.deletedAt !== null) {
      // Already deleted remotely; mark synced cleanly
      await database.accountTrades.put({
        ...undoTrade,
        syncStatus: 'synced',
        serverVersion: remTrade?.version ?? undoTrade.serverVersion,
        lastSyncedAt: now,
      });
      continue;
    }

    const localOut = await database.accounts.get(undoTrade.outgoingAccountId);
    const localIn = await database.accounts.get(undoTrade.incomingAccountId);
    const remOut = remoteAccMap.get(undoTrade.outgoingAccountId);
    const remIn = remoteAccMap.get(undoTrade.incomingAccountId);

    if (!localOut || !localIn || !remOut || !remIn) {
      protectedAccountIds.add(undoTrade.outgoingAccountId);
      protectedAccountIds.add(undoTrade.incomingAccountId);
      continue;
    }

    if (
      remIn.status !== 'unsold' ||
      remTrade.version !== undoTrade.serverVersion ||
      remIn.version !== localIn.serverVersion ||
      remOut.version !== localOut.serverVersion
    ) {
      const conflictRecord: SyncConflict = {
        id: `account_trade:${undoTrade.id}`,
        entityType: 'account_trade',
        entityId: undoTrade.id,
        localRecord: undoTrade,
        remoteRecord: remTrade,
        detectedAt: now,
        reason:
          remIn.status !== 'unsold'
            ? 'Cannot undo trade because the received trade-in account was already sold or traded remotely.'
            : 'Trade or linked accounts were modified remotely before undo could sync.',
      };
      await database.transaction(
        'rw',
        [database.accountTrades, database.syncConflicts],
        async () => {
          await database.accountTrades.put({ ...undoTrade, syncStatus: 'conflict' });
          await database.syncConflicts.put(conflictRecord);
        },
      );
      protectedAccountIds.add(undoTrade.outgoingAccountId);
      protectedAccountIds.add(undoTrade.incomingAccountId);
      conflicts += 1;
      continue;
    }

    if (!adapter.undoAccountTrade) {
      errors.push('Cloud adapter does not support trade undo RPC.');
      continue;
    }

    try {
      const res = await adapter.undoAccountTrade(userId, {
        trade: undoTrade,
        outgoingAccount: localOut,
        incomingAccount: localIn,
      });

      remoteById.set(res.trade.id, res.trade);
      remoteAccMap.set(res.outgoingAccount.id, res.outgoingAccount);
      remoteAccMap.set(res.incomingAccount.id, res.incomingAccount);

      const remoteIdx = remoteTrades.findIndex((t) => t.id === res.trade.id);
      if (remoteIdx >= 0) remoteTrades[remoteIdx] = res.trade;
      const outIdx = remoteAccounts.findIndex((a) => a.id === res.outgoingAccount.id);
      if (outIdx >= 0) remoteAccounts[outIdx] = res.outgoingAccount;
      const inIdx = remoteAccounts.findIndex((a) => a.id === res.incomingAccount.id);
      if (inIdx >= 0) remoteAccounts[inIdx] = res.incomingAccount;

      await database.transaction(
        'rw',
        [database.accountTrades, database.accounts, database.accountFundingAllocations],
        async () => {
          await database.accountTrades.put({
            ...res.trade,
            syncStatus: 'synced',
            serverVersion: res.trade.version,
            lastSyncedAt: now,
          });
          await database.accounts.put({
            ...res.incomingAccount,
            syncStatus: 'synced',
            serverVersion: res.incomingAccount.version,
            lastSyncedAt: now,
          });
          const latestLocalOut = await database.accounts.get(res.outgoingAccount.id);
          const outStillUntouched =
            !latestLocalOut ||
            latestLocalOut.deletedAt === null &&
              latestLocalOut.status === 'unsold' &&
              latestLocalOut.remark === res.outgoingAccount.remark;

          await database.accounts.put({
            ...(outStillUntouched || !latestLocalOut ? res.outgoingAccount : latestLocalOut),
            version: outStillUntouched
              ? res.outgoingAccount.version
              : Math.max(latestLocalOut.version, res.outgoingAccount.version + 1),
            serverVersion: res.outgoingAccount.version,
            syncStatus: outStillUntouched ? 'synced' : 'pending',
            lastSyncedAt: now,
          });

          const allocs = await database.accountFundingAllocations
            .where('tradeId')
            .equals(undoTrade.id)
            .toArray();
          for (const al of allocs) {
            await database.accountFundingAllocations.delete(al.id);
          }
        },
      );
      pushed += 1;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Failed to push trade undo.');
      protectedAccountIds.add(undoTrade.outgoingAccountId);
      protectedAccountIds.add(undoTrade.incomingAccountId);
    }
  }

  return { pushed, conflicts, protectedAccountIds, errors };
}

/**
 * Ensures newly offline-created `purchased` accounts that were already traded offline exist
 * remotely in their pre-trade `unsold` baseline before trade RPCs run.
 */
async function preCreatePendingTradeOutgoingAccounts(
  userId: string,
  adapter: RemoteSyncAdapter,
  remoteAccounts: CodmAccount[],
  remoteAllocs: AccountFundingAllocation[],
  database: EvannFinanceDB,
  now: string,
): Promise<{ pushed: number; errors: string[] }> {
  const [localAccounts, localTrades, localAllocs] = await Promise.all([
    database.accounts.toArray(),
    database.accountTrades.toArray(),
    database.accountFundingAllocations.toArray(),
  ]);

  const remoteAccMap = new Map(remoteAccounts.map((a) => [a.id, a]));
  const localAccMap = new Map(localAccounts.map((a) => [a.id, a]));
  const activePendingOutgoingIds = new Set(
    localTrades
      .filter((t) => !t.deletedAt && t.syncStatus === 'pending' && t.serverVersion === null)
      .map((t) => t.outgoingAccountId),
  );

  let pushed = 0;
  const errors: string[] = [];

  for (const accId of activePendingOutgoingIds) {
    if (remoteAccMap.has(accId)) continue;
    const localAcc = localAccMap.get(accId);
    if (!localAcc || localAcc.deletedAt || (localAcc.tradeType ?? 'purchased') !== 'purchased') {
      continue;
    }

    const activePurchaseAllocs = localAllocs.filter(
      (a) => a.accountId === accId && !a.deletedAt && !a.tradeId,
    );

    const baselineUnsold: CodmAccount = {
      ...localAcc,
      status: 'unsold',
      tradedAt: null,
      tradeChainId: null,
      sellingAmountMinor: null,
      soldAt: null,
      version: 1,
      serverVersion: null,
    };

    try {
      const committedVer = await adapter.upsertAccountWithAllocations(
        userId,
        baselineUnsold,
        activePurchaseAllocs,
      );
      const syncedRemote: CodmAccount = {
        ...baselineUnsold,
        version: committedVer,
        serverVersion: committedVer,
        syncStatus: 'synced',
        lastSyncedAt: now,
      };
      remoteAccounts.push(syncedRemote);
      for (const al of activePurchaseAllocs) {
        remoteAllocs.push({
          ...al,
          syncStatus: 'synced',
          serverVersion: al.version,
          lastSyncedAt: now,
        });
      }

      await database.transaction(
        'rw',
        [database.accounts, database.accountFundingAllocations],
        async () => {
          await database.accounts.put({
            ...localAcc,
            serverVersion: committedVer,
            version: Math.max(localAcc.version, committedVer + 1),
          });
          for (const al of activePurchaseAllocs) {
            await database.accountFundingAllocations.put({
              ...al,
              syncStatus: 'synced',
              serverVersion: al.version,
              lastSyncedAt: now,
            });
          }
        },
      );
      pushed += 1;
    } catch (err) {
      errors.push(
        err instanceof Error
          ? err.message
          : 'Failed to initialize traded account baseline on server.',
      );
    }
  }

  return { pushed, errors };
}

/**
 * Synchronizes active account trades in topological chain order and pulls remote trades.
 */
async function syncAccountTrades(
  userId: string,
  adapter: RemoteSyncAdapter,
  remoteTrades: AccountTrade[],
  remoteAccounts: CodmAccount[],
  remoteAllocs: AccountFundingAllocation[],
  database: EvannFinanceDB,
  now: string,
  protectedAccountIds: Set<string>,
): Promise<{
  pushed: number;
  pulled: number;
  conflicts: number;
  errors: string[];
}> {
  const localTrades = await database.accountTrades.toArray();
  const remoteTradeMap = new Map(remoteTrades.map((t) => [t.id, t]));
  const remoteTradeByOpId = new Map(remoteTrades.map((t) => [t.operationId, t]));
  const remoteAccMap = new Map(remoteAccounts.map((a) => [a.id, a]));
  const localTradeMap = new Map(localTrades.map((t) => [t.id, t]));

  let pushed = 0;
  let pulled = 0;
  let conflicts = 0;
  const errors: string[] = [];

  // 1. Push pending active trades in parent-before-child topological chain order
  const pendingActive = topologicalSortPendingTrades(
    localTrades.filter((t) => !t.deletedAt && t.syncStatus === 'pending'),
  );

  for (const localTrade of pendingActive) {
    if (protectedAccountIds.has(localTrade.outgoingAccountId)) {
      protectedAccountIds.add(localTrade.incomingAccountId);
      continue;
    }

    const remoteTrade =
      remoteTradeMap.get(localTrade.id) ?? remoteTradeByOpId.get(localTrade.operationId);

    // 1a. Existing trade -> non-financial metadata update (notes / estimated incoming value)
    if (remoteTrade) {
      if (remoteTrade.deletedAt !== null) {
        const conflictRecord: SyncConflict = {
          id: `account_trade:${localTrade.id}`,
          entityType: 'account_trade',
          entityId: localTrade.id,
          localRecord: localTrade,
          remoteRecord: remoteTrade,
          detectedAt: now,
          reason: 'This trade was undone remotely while edited offline.',
        };
        await database.transaction(
          'rw',
          [database.accountTrades, database.syncConflicts],
          async () => {
            await database.accountTrades.put({ ...localTrade, syncStatus: 'conflict' });
            await database.syncConflicts.put(conflictRecord);
          },
        );
        protectedAccountIds.add(localTrade.outgoingAccountId);
        protectedAccountIds.add(localTrade.incomingAccountId);
        conflicts += 1;
        continue;
      }

      const remoteChanged =
        localTrade.serverVersion === null ||
        remoteTrade.version !== localTrade.serverVersion;

      if (!remoteChanged) {
        if (!adapter.updateAccountTradeMetadata) {
          errors.push('Cloud adapter does not support updating trade metadata.');
          continue;
        }
        try {
          const res = await adapter.updateAccountTradeMetadata(userId, {
            trade: localTrade,
          });
          remoteTradeMap.set(res.trade.id, res.trade);
          remoteAccMap.set(res.incomingAccount.id, res.incomingAccount);
          const accIdx = remoteAccounts.findIndex((a) => a.id === res.incomingAccount.id);
          if (accIdx >= 0) remoteAccounts[accIdx] = res.incomingAccount;

          await database.transaction(
            'rw',
            [database.accountTrades, database.accounts],
            async () => {
              await database.accountTrades.put({
                ...res.trade,
                syncStatus: 'synced',
                serverVersion: res.trade.version,
                lastSyncedAt: now,
              });
              const locIn = await database.accounts.get(res.incomingAccount.id);
              if (locIn && locIn.syncStatus !== 'conflict') {
                const keepLocalStatus = locIn.status !== res.incomingAccount.status;
                await database.accounts.put({
                  ...(keepLocalStatus ? locIn : res.incomingAccount),
                  estimatedValueMinor: res.incomingAccount.estimatedValueMinor,
                  version: keepLocalStatus
                    ? Math.max(locIn.version, res.incomingAccount.version + 1)
                    : res.incomingAccount.version,
                  serverVersion: res.incomingAccount.version,
                  syncStatus: keepLocalStatus ? locIn.syncStatus : 'synced',
                  lastSyncedAt: now,
                });
              }
            },
          );
          pushed += 1;
        } catch (err) {
          errors.push(
            err instanceof Error ? err.message : 'Failed to update trade metadata.',
          );
        }
        continue;
      }

      if (accountTradesEqual(localTrade, remoteTrade)) {
        await database.accountTrades.put({
          ...localTrade,
          version: Math.max(localTrade.version, remoteTrade.version),
          serverVersion: remoteTrade.version,
          syncStatus: 'synced',
          lastSyncedAt: now,
        });
        continue;
      }

      const conflictRecord: SyncConflict = {
        id: `account_trade:${localTrade.id}`,
        entityType: 'account_trade',
        entityId: localTrade.id,
        localRecord: localTrade,
        remoteRecord: remoteTrade,
        detectedAt: now,
        reason: 'Trade notes or valuation changed both locally and on another device.',
      };
      await database.transaction(
        'rw',
        [database.accountTrades, database.syncConflicts],
        async () => {
          await database.accountTrades.put({ ...localTrade, syncStatus: 'conflict' });
          await database.syncConflicts.put(conflictRecord);
        },
      );
      conflicts += 1;
      continue;
    }

    // 1b. Brand-new trade execution
    const localOut = await database.accounts.get(localTrade.outgoingAccountId);
    const localIn = await database.accounts.get(localTrade.incomingAccountId);
    if (!localOut || !localIn) {
      protectedAccountIds.add(localTrade.outgoingAccountId);
      protectedAccountIds.add(localTrade.incomingAccountId);
      continue;
    }

    const competingRemoteTrade = remoteTrades.find(
      (rt) => !rt.deletedAt && rt.outgoingAccountId === localTrade.outgoingAccountId,
    );
    const remoteOut = remoteAccMap.get(localTrade.outgoingAccountId);

    if (
      competingRemoteTrade ||
      !remoteOut ||
      remoteOut.status !== 'unsold' ||
      (localOut.serverVersion !== null && remoteOut.version !== localOut.serverVersion)
    ) {
      if (competingRemoteTrade || (remoteOut && remoteOut.status !== 'unsold')) {
        const conflictRecord: SyncConflict = {
          id: `account_trade:${localTrade.id}`,
          entityType: 'account_trade',
          entityId: localTrade.id,
          localRecord: localTrade,
          remoteRecord: competingRemoteTrade ?? localTrade,
          detectedAt: now,
          reason:
            'The outgoing account was already sold, deleted, or traded on another device.',
        };
        await database.transaction(
          'rw',
          [database.accountTrades, database.syncConflicts],
          async () => {
            await database.accountTrades.put({ ...localTrade, syncStatus: 'conflict' });
            await database.syncConflicts.put(conflictRecord);
          },
        );
        protectedAccountIds.add(localTrade.outgoingAccountId);
        protectedAccountIds.add(localTrade.incomingAccountId);
        conflicts += 1;
      }
      continue;
    }

    if (!adapter.executeAccountTrade) {
      errors.push('Cloud adapter does not support atomic account trade RPC.');
      protectedAccountIds.add(localTrade.incomingAccountId);
      continue;
    }

    const extraAllocs = (
      await database.accountFundingAllocations
        .where('tradeId')
        .equals(localTrade.id)
        .toArray()
    ).filter((a) => !a.deletedAt);

    try {
      const res = await adapter.executeAccountTrade(userId, {
        trade: localTrade,
        outgoingAccount: {
          ...localOut,
          serverVersion: remoteOut.version,
        },
        incomingAccount: localIn,
        extraAllocations: extraAllocs,
      });

      remoteTradeMap.set(res.trade.id, res.trade);
      remoteTrades.push(res.trade);
      remoteAccMap.set(res.outgoingAccount.id, res.outgoingAccount);
      remoteAccMap.set(res.incomingAccount.id, res.incomingAccount);
      const outIdx = remoteAccounts.findIndex((a) => a.id === res.outgoingAccount.id);
      if (outIdx >= 0) remoteAccounts[outIdx] = res.outgoingAccount;
      else remoteAccounts.push(res.outgoingAccount);
      const inIdx = remoteAccounts.findIndex((a) => a.id === res.incomingAccount.id);
      if (inIdx >= 0) remoteAccounts[inIdx] = res.incomingAccount;
      else remoteAccounts.push(res.incomingAccount);
      for (const al of res.allocations) {
        remoteAllocs.push(al);
      }

      await database.transaction(
        'rw',
        [database.accountTrades, database.accounts, database.accountFundingAllocations],
        async () => {
          await database.accountTrades.put({
            ...res.trade,
            syncStatus: 'synced',
            serverVersion: res.trade.version,
            lastSyncedAt: now,
          });

          const latestOut = await database.accounts.get(res.outgoingAccount.id);
          const outRemarkEdited =
            latestOut && latestOut.remark !== res.outgoingAccount.remark;
          await database.accounts.put({
            ...(outRemarkEdited && latestOut ? latestOut : res.outgoingAccount),
            version:
              outRemarkEdited && latestOut
                ? Math.max(latestOut.version, res.outgoingAccount.version + 1)
                : res.outgoingAccount.version,
            serverVersion: res.outgoingAccount.version,
            syncStatus: outRemarkEdited ? 'pending' : 'synced',
            lastSyncedAt: now,
          });

          const latestIn = await database.accounts.get(res.incomingAccount.id);
          const inHasPostTradeOfflineChanges =
            latestIn &&
            (latestIn.status !== 'unsold' ||
              latestIn.remark !== res.incomingAccount.remark ||
              (latestIn.estimatedValueMinor ?? null) !==
                (res.incomingAccount.estimatedValueMinor ?? null));

          await database.accounts.put({
            ...(inHasPostTradeOfflineChanges && latestIn
              ? latestIn
              : res.incomingAccount),
            version:
              inHasPostTradeOfflineChanges && latestIn
                ? Math.max(latestIn.version, res.incomingAccount.version + 1)
                : res.incomingAccount.version,
            serverVersion: res.incomingAccount.version,
            syncStatus: inHasPostTradeOfflineChanges ? 'pending' : 'synced',
            lastSyncedAt: now,
          });

          for (const remAl of res.allocations) {
            await database.accountFundingAllocations.put({
              ...remAl,
              syncStatus: 'synced',
              serverVersion: remAl.version,
              lastSyncedAt: now,
            });
          }
        },
      );
      pushed += 1;
    } catch (err) {
      errors.push(
        err instanceof Error ? err.message : 'Failed to push account trade.',
      );
      protectedAccountIds.add(localTrade.outgoingAccountId);
      protectedAccountIds.add(localTrade.incomingAccountId);
    }
  }

  // 2. Pull remote trades that are new or updated cleanly
  for (const remTrade of remoteTrades) {
    const localTrade = localTradeMap.get(remTrade.id);
    if (!localTrade) {
      await database.accountTrades.put({
        ...remTrade,
        syncStatus: 'synced',
        serverVersion: remTrade.version,
        lastSyncedAt: now,
      });
      pulled += 1;
      continue;
    }

    if (localTrade.syncStatus === 'conflict' || localTrade.syncStatus === 'pending') {
      continue;
    }

    if (
      remTrade.version > (localTrade.serverVersion ?? 0) ||
      !sameTimestamp(remTrade.updatedAt, localTrade.updatedAt) ||
      !accountTradesEqual(localTrade, remTrade)
    ) {
      await database.accountTrades.put({
        ...remTrade,
        syncStatus: 'synced',
        serverVersion: remTrade.version,
        lastSyncedAt: now,
      });
      pulled += 1;
    }
  }

  return { pushed, pulled, conflicts, errors };
}

export interface ResolveSyncConflictOptions {
  confirmSemanticChange?: boolean;
  competingRemoteSourceAction?: 'restore_source' | 'keep_retired';
}

export interface OpeningBalanceConflictMeta {
  isCompetingRemote: boolean;
  isRemotePlaceholder: boolean;
  hasLocalConversion: boolean;
  hasRemoteConversion: boolean;
  restoresPendingConversionOnKeepRemote: boolean;
  turnsIntoStandaloneOnKeepLocal: boolean;
  replacesCompetingConversionOnKeepLocal: boolean;
  requiresRemoteSourceActionOnKeepLocal: boolean;
  remoteSourceEditedAmount: boolean;
  requiresConfirmOnKeepLocal: boolean;
  requiresConfirmOnKeepRemote: boolean;
}

export function getOpeningBalanceConflictMeta(
  conflict: SyncConflict,
  localSourceAmountMinor?: number | null,
): OpeningBalanceConflictMeta {
  const localOb = conflict.localRecord as OpeningBalance;
  const remoteOb = conflict.remoteRecord as OpeningBalance;
  const isCompetingRemote = remoteOb.id !== localOb.id && !remoteOb.deletedAt;
  const isRemotePlaceholder =
    remoteOb.id === localOb.id && localOb.serverVersion === null;
  const hasLocalConversion = Boolean(
    localOb.convertedFromId && localOb.convertedFromType,
  );
  const hasRemoteConversion = Boolean(
    remoteOb.convertedFromId && remoteOb.convertedFromType,
  );
  const restoresPendingConversionOnKeepRemote = Boolean(
    hasLocalConversion &&
      !conflict.remoteSourceDeleted &&
      (localOb.serverVersion === null || isCompetingRemote),
  );
  const turnsIntoStandaloneOnKeepLocal = Boolean(
    hasLocalConversion && conflict.remoteSourceDeleted,
  );
  const replacesCompetingConversionOnKeepLocal = Boolean(
    isCompetingRemote && (hasLocalConversion || hasRemoteConversion),
  );
  const requiresRemoteSourceActionOnKeepLocal = Boolean(
    isCompetingRemote && hasRemoteConversion,
  );
  const remoteSourceEditedAmount = Boolean(
    !conflict.remoteSourceDeleted &&
      hasLocalConversion &&
      conflict.remoteSourceRecord &&
      localSourceAmountMinor !== undefined &&
      localSourceAmountMinor !== null &&
      localSourceAmountMinor !== conflict.remoteSourceRecord.amountMinor,
  );

  return {
    isCompetingRemote,
    isRemotePlaceholder,
    hasLocalConversion,
    hasRemoteConversion,
    restoresPendingConversionOnKeepRemote,
    turnsIntoStandaloneOnKeepLocal,
    replacesCompetingConversionOnKeepLocal,
    requiresRemoteSourceActionOnKeepLocal,
    remoteSourceEditedAmount,
    requiresConfirmOnKeepLocal:
      turnsIntoStandaloneOnKeepLocal ||
      replacesCompetingConversionOnKeepLocal ||
      remoteSourceEditedAmount,
    requiresConfirmOnKeepRemote: restoresPendingConversionOnKeepRemote,
  };
}

function isOpeningBalanceConflictError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('concurrency conflict') ||
    lower.includes('opening balance conflict') ||
    lower.includes('already exists') ||
    lower.includes('already deleted') ||
    lower.includes('already been deleted') ||
    lower.includes('already reversed') ||
    lower.includes('already been reversed') ||
    lower.includes('permanently deleted') ||
    lower.includes('already converted') ||
    lower.includes('cannot be reactivated') ||
    lower.includes('no longer exists')
  );
}

async function syncOpeningBalances(
  userId: string,
  adapter: RemoteSyncAdapter,
  remoteOpeningBalances: OpeningBalance[],
  remoteIncomes: OtherIncome[],
  remoteExpenses: Expense[],
  database: EvannFinanceDB,
  now: string,
): Promise<{
  pushed: number;
  pulled: number;
  errors: string[];
  protectedIncomeIds: Set<string>;
  protectedExpenseIds: Set<string>;
}> {
  let pushed = 0;
  let pulled = 0;
  const errors: string[] = [];
  const protectedIncomeIds = new Set<string>();
  const protectedExpenseIds = new Set<string>();

  const protectSource = (ob: OpeningBalance) => {
    if (!ob.convertedFromId || !ob.convertedFromType) return;
    if (ob.convertedFromType === 'income') protectedIncomeIds.add(ob.convertedFromId);
    else protectedExpenseIds.add(ob.convertedFromId);
  };

  // Push deletions & reversals BEFORE new creations/conversions so single-active replacement works in one sync pass.
  const localRows = [...(await database.openingBalances.toArray())].sort(
    (a, b) => Number(b.deletedAt !== null) - Number(a.deletedAt !== null),
  );
  const remoteMap = new Map(remoteOpeningBalances.map((r) => [r.id, r]));
  const getRemoteActiveOb = () =>
    Array.from(remoteMap.values()).find((r) => !r.deletedAt) ?? null;
  const findRemoteSource = (ob: OpeningBalance): OtherIncome | Expense | undefined => {
    if (!ob.convertedFromId || !ob.convertedFromType) return undefined;
    return ob.convertedFromType === 'income'
      ? remoteIncomes.find((i) => i.id === ob.convertedFromId)
      : remoteExpenses.find((e) => e.id === ob.convertedFromId);
  };

  for (const local of localRows) {
    if (local.syncStatus === 'conflict') {
      protectSource(local);
      continue;
    }
    const remote = remoteMap.get(local.id);

    if (local.syncStatus === 'pending') {
      if (local.deletedAt !== null) {
        if (local.conversionReversedAt && local.convertedFromId && local.convertedFromType) {
          if (!remote && local.serverVersion === null) {
            await database.openingBalances.put({
              ...local,
              syncStatus: 'synced',
              lastSyncedAt: now,
            });
            continue;
          }
          if (!adapter.reverseOpeningBalanceConversion) continue;
          try {
            const res = await adapter.reverseOpeningBalanceConversion(userId, {
              openingBalance: local,
            });
            await database.transaction(
              'rw',
              [database.openingBalances, database.otherIncomes, database.expenses],
              async () => {
                await database.openingBalances.put({
                  ...res.openingBalance,
                  lastSyncedAt: now,
                });
                if (res.sourceRecord) {
                  if (local.convertedFromType === 'income') {
                    await database.otherIncomes.put({
                      ...(res.sourceRecord as OtherIncome),
                      lastSyncedAt: now,
                    });
                  } else {
                    await database.expenses.put({
                      ...(res.sourceRecord as Expense),
                      lastSyncedAt: now,
                    });
                  }
                }
              },
            );
            remoteMap.set(res.openingBalance.id, res.openingBalance);
            if (res.sourceRecord) {
              if (local.convertedFromType === 'income') {
                const idx = remoteIncomes.findIndex((i) => i.id === res.sourceRecord!.id);
                if (idx >= 0) remoteIncomes[idx] = res.sourceRecord as OtherIncome;
                else remoteIncomes.push(res.sourceRecord as OtherIncome);
              } else {
                const idx = remoteExpenses.findIndex((e) => e.id === res.sourceRecord!.id);
                if (idx >= 0) remoteExpenses[idx] = res.sourceRecord as Expense;
                else remoteExpenses.push(res.sourceRecord as Expense);
              }
            }
            pushed += 1;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const remoteSrc = findRemoteSource(local);
            if (remote && isOpeningBalanceConflictError(msg)) {
              protectSource(local);
              await database.transaction(
                'rw',
                [database.openingBalances, database.syncConflicts],
                async () => {
                  await database.openingBalances.put({ ...local, syncStatus: 'conflict' });
                  await database.syncConflicts.put({
                    id: `opening_balance:${local.id}`,
                    entityType: 'opening_balance',
                    entityId: local.id,
                    localRecord: { ...local, syncStatus: 'conflict' },
                    remoteRecord: remote,
                    remoteSourceRecord: remoteSrc ?? null,
                    remoteSourceVersion: remoteSrc?.version ?? null,
                    remoteSourceDeleted: remoteSrc ? remoteSrc.deletedAt !== null : false,
                    detectedAt: now,
                    reason: msg,
                  });
                },
              );
            } else {
              errors.push(msg);
            }
          }
          continue;
        }

        if (!remote && local.serverVersion === null) {
          await database.openingBalances.put({
            ...local,
            syncStatus: 'synced',
            lastSyncedAt: now,
          });
          continue;
        }
        if (!adapter.deleteOpeningBalance) continue;
        try {
          const synced = await adapter.deleteOpeningBalance(userId, local);
          await database.openingBalances.put({ ...synced, lastSyncedAt: now });
          remoteMap.set(synced.id, synced);
          pushed += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const remoteSrc = findRemoteSource(local);
          if (remote && isOpeningBalanceConflictError(msg)) {
            protectSource(local);
            await database.transaction(
              'rw',
              [database.openingBalances, database.syncConflicts],
              async () => {
                await database.openingBalances.put({ ...local, syncStatus: 'conflict' });
                await database.syncConflicts.put({
                  id: `opening_balance:${local.id}`,
                  entityType: 'opening_balance',
                  entityId: local.id,
                  localRecord: { ...local, syncStatus: 'conflict' },
                  remoteRecord: remote,
                  remoteSourceRecord: remoteSrc ?? null,
                  remoteSourceVersion: remoteSrc?.version ?? null,
                  remoteSourceDeleted: remoteSrc ? remoteSrc.deletedAt !== null : false,
                  detectedAt: now,
                  reason: msg,
                });
              },
            );
          } else {
            errors.push(msg);
          }
        }
        continue;
      }

      if (errors.length > 0) {
        // Do not push active creations/conversions while a preceding deletion/reversal failed transiently.
        continue;
      }

      if (
        local.convertedFromId !== null &&
        local.convertedFromType !== null &&
        local.serverVersion === null &&
        (!remote || remote.operationId === local.operationId)
      ) {
        if (!adapter.convertToOpeningBalance) continue;
        const sourceRecord =
          local.convertedFromType === 'income'
            ? await database.otherIncomes.get(local.convertedFromId)
            : await database.expenses.get(local.convertedFromId);

        try {
          const res = await adapter.convertToOpeningBalance(userId, {
            openingBalance: local,
            sourceRecord,
          });
          await database.transaction(
            'rw',
            [database.openingBalances, database.otherIncomes, database.expenses],
            async () => {
              await database.openingBalances.put({
                ...res.openingBalance,
                lastSyncedAt: now,
              });
              if (res.sourceRecord) {
                if (local.convertedFromType === 'income') {
                  await database.otherIncomes.put({
                    ...(res.sourceRecord as OtherIncome),
                    lastSyncedAt: now,
                  });
                } else {
                  await database.expenses.put({
                    ...(res.sourceRecord as Expense),
                    lastSyncedAt: now,
                  });
                }
              }
            },
          );
          remoteMap.set(res.openingBalance.id, res.openingBalance);
          if (res.sourceRecord) {
            if (local.convertedFromType === 'income') {
              const idx = remoteIncomes.findIndex((i) => i.id === res.sourceRecord!.id);
              if (idx >= 0) remoteIncomes[idx] = res.sourceRecord as OtherIncome;
              else remoteIncomes.push(res.sourceRecord as OtherIncome);
            } else {
              const idx = remoteExpenses.findIndex((e) => e.id === res.sourceRecord!.id);
              if (idx >= 0) remoteExpenses[idx] = res.sourceRecord as Expense;
              else remoteExpenses.push(res.sourceRecord as Expense);
            }
          }
          pushed += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const competingRemote = remote ?? getRemoteActiveOb() ?? local;
          const remoteSrc = findRemoteSource(local);
          if (isOpeningBalanceConflictError(msg)) {
            protectSource(local);
            await database.transaction(
              'rw',
              [database.openingBalances, database.syncConflicts],
              async () => {
                await database.openingBalances.put({ ...local, syncStatus: 'conflict' });
                await database.syncConflicts.put({
                  id: `opening_balance:${local.id}`,
                  entityType: 'opening_balance',
                  entityId: local.id,
                  localRecord: { ...local, syncStatus: 'conflict' },
                  remoteRecord: competingRemote,
                  remoteSourceRecord: remoteSrc ?? null,
                  remoteSourceVersion: remoteSrc?.version ?? null,
                  remoteSourceDeleted: remoteSrc ? remoteSrc.deletedAt !== null : false,
                  detectedAt: now,
                  reason: msg,
                });
              },
            );
          } else {
            errors.push(msg);
          }
        }
        continue;
      }

      if (!adapter.upsertOpeningBalance) continue;
      try {
        const synced = await adapter.upsertOpeningBalance(userId, local);
        await database.openingBalances.put({ ...synced, lastSyncedAt: now });
        remoteMap.set(synced.id, synced);
        pushed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const competingRemote = remote ?? getRemoteActiveOb() ?? local;
        const remoteSrc = findRemoteSource(local);
        if (isOpeningBalanceConflictError(msg)) {
          protectSource(local);
          await database.transaction(
            'rw',
            [database.openingBalances, database.syncConflicts],
            async () => {
              await database.openingBalances.put({ ...local, syncStatus: 'conflict' });
              await database.syncConflicts.put({
                id: `opening_balance:${local.id}`,
                entityType: 'opening_balance',
                entityId: local.id,
                localRecord: { ...local, syncStatus: 'conflict' },
                remoteRecord: competingRemote,
                remoteSourceRecord: remoteSrc ?? null,
                remoteSourceVersion: remoteSrc?.version ?? null,
                remoteSourceDeleted: remoteSrc ? remoteSrc.deletedAt !== null : false,
                detectedAt: now,
                reason: msg,
              });
            },
          );
        } else {
          errors.push(msg);
        }
      }
    }
  }

  const refreshedLocals = await database.openingBalances.toArray();
  const refreshedMap = new Map(refreshedLocals.map((r) => [r.id, r]));

  for (const r of remoteMap.values()) {
    const local = refreshedMap.get(r.id);
    if (!local) {
      await database.openingBalances.put({
        ...r,
        syncStatus: 'synced',
        serverVersion: r.version,
        lastSyncedAt: now,
      });
      pulled += 1;
      continue;
    }
    if (local.syncStatus === 'synced') {
      if (!openingBalancesEqual(local, r) || r.version !== local.version) {
        await database.openingBalances.put({
          ...r,
          syncStatus: 'synced',
          serverVersion: r.version,
          lastSyncedAt: now,
        });
        pulled += 1;
      }
      continue;
    }
    const remoteChanged =
      local.serverVersion === null || r.version !== local.serverVersion;
    if (
      local.syncStatus === 'pending' &&
      remoteChanged &&
      !openingBalancesEqual(local, r)
    ) {
      const remoteSrc = findRemoteSource(local);
      protectSource(local);
      await database.transaction(
        'rw',
        [database.openingBalances, database.syncConflicts],
        async () => {
          await database.openingBalances.put({ ...local, syncStatus: 'conflict' });
          await database.syncConflicts.put({
            id: `opening_balance:${local.id}`,
            entityType: 'opening_balance',
            entityId: local.id,
            localRecord: { ...local, syncStatus: 'conflict' },
            remoteRecord: r,
            remoteSourceRecord: remoteSrc ?? null,
            remoteSourceVersion: remoteSrc?.version ?? null,
            remoteSourceDeleted: remoteSrc ? remoteSrc.deletedAt !== null : false,
            detectedAt: now,
            reason: 'Modified both locally and remotely while offline.',
          });
        },
      );
    }
  }

  for (const row of refreshedLocals) {
    if (row.syncStatus !== 'synced') {
      protectSource(row);
    }
  }

  return { pushed, pulled, errors, protectedIncomeIds, protectedExpenseIds };
}

/**
 * Runs a full transaction-safe bidirectional synchronization pass against a RemoteSyncAdapter.
 * - Pass 0/1: Reconcile operationId retries, push pending trade undos, repayment soft-deletes & account capacity releases.
 * - Pass 1.5: Push/pull opening balances & atomic income/expense conversions.
 * - Pass 2: Sync parent loans, expenses, and other incomes.
 * - Pass 3: Pre-create any offline traded purchased accounts -> execute/pull account trades -> sync accounts + allocations.
 * - Pass 4: Sync remaining loan repayments.
 */
export async function runSync(
  userId: string,
  adapter: RemoteSyncAdapter,
  database: EvannFinanceDB = getActiveDatabase(),
): Promise<SyncRunResult> {
  const now = new Date().toISOString();
  const remote = await adapter.fetchAll(userId);
  const remoteAccounts = [...(remote.accounts ?? [])];
  const remoteExpenses = [...(remote.expenses ?? [])];
  const remoteIncomes = [...(remote.otherIncomes ?? [])];
  const remoteOpeningBalances = [...(remote.openingBalances ?? [])];
  const remoteLoans = remote.loans ?? [];
  const remoteRepayments = remote.loanRepayments ?? [];
  const remoteAllocations = [...(remote.accountFundingAllocations ?? [])];
  const remoteTrades = [...(remote.accountTrades ?? [])];

  // Pass 1: Child soft-deletes, trade undos & account capacity releases first
  const tradeUndoRes = await reconcileAndPushPendingTradeUndos(
    userId,
    adapter,
    remoteTrades,
    remoteAccounts,
    remoteAllocations,
    database,
    now,
  );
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
    tradeUndoRes.protectedAccountIds,
  );

  // Pass 1.5: Opening balances & atomic income/expense -> opening balance conversions
  const obRes = await syncOpeningBalances(
    userId,
    adapter,
    remoteOpeningBalances,
    remoteIncomes,
    remoteExpenses,
    database,
    now,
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
    remoteExpenses,
    (r) => adapter.upsertExpense(userId, r),
    ledgerEqual,
    database,
    now,
    obRes.protectedExpenseIds,
  );

  const incRes = await syncEntityCollection<OtherIncome>(
    'income',
    database.otherIncomes,
    remoteIncomes,
    (r) => adapter.upsertOtherIncome(userId, r),
    ledgerEqual,
    database,
    now,
    obRes.protectedIncomeIds,
  );

  // Pass 3a: Push any offline-created purchased account that already has an active offline trade
  const preOut = await preCreatePendingTradeOutgoingAccounts(
    userId,
    adapter,
    remoteAccounts,
    remoteAllocations,
    database,
    now,
  );

  // Pass 3b: Execute/pull atomic account trades in topological chain order
  const tradeRes = await syncAccountTrades(
    userId,
    adapter,
    remoteTrades,
    remoteAccounts,
    remoteAllocations,
    database,
    now,
    tradeUndoRes.protectedAccountIds,
  );

  // Pass 3c: Sync remaining accounts + allocations (skipping conflict/protected trade accounts and uncreated trade-ins)
  const latestLocalAccounts = await database.accounts.toArray();
  const remoteTradeIdsNow = new Set(remoteTrades.map((t) => t.id));
  const skipBundleIds = new Set<string>([
    ...preAcc.pushedIds,
    ...tradeUndoRes.protectedAccountIds,
  ]);
  for (const acc of latestLocalAccounts) {
    if (
      acc.tradeType === 'trade_in' &&
      acc.serverVersion === null &&
      acc.sourceTradeId &&
      !remoteTradeIdsNow.has(acc.sourceTradeId)
    ) {
      skipBundleIds.add(acc.id);
    }
  }

  const accRes = await syncAccountBundles(
    userId,
    adapter,
    remoteAccounts,
    remoteAllocations,
    database,
    now,
    false,
    skipBundleIds,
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
    ...tradeUndoRes.errors,
    ...preRep.errors,
    ...preAcc.errors,
    ...obRes.errors,
    ...loanRes.errors,
    ...expRes.errors,
    ...incRes.errors,
    ...preOut.errors,
    ...tradeRes.errors,
    ...accRes.errors,
    ...repRes.errors,
  ];
  if (allErrors.length > 0) {
    throw new Error(allErrors[0]);
  }

  const totalConflicts = await database.syncConflicts.count();

  return {
    pushedCount:
      tradeUndoRes.pushed +
      preRep.pushed +
      preAcc.pushed +
      obRes.pushed +
      loanRes.pushed +
      expRes.pushed +
      incRes.pushed +
      preOut.pushed +
      tradeRes.pushed +
      accRes.pushed +
      repRes.pushed,
    pulledCount:
      preAcc.pulled +
      obRes.pulled +
      loanRes.pulled +
      expRes.pulled +
      incRes.pulled +
      tradeRes.pulled +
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
  options?: ResolveSyncConflictOptions,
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

  if (conflict.entityType === 'account_trade') {
    const localTrade = conflict.localRecord as AccountTrade;
    const remoteTrade = conflict.remoteRecord as AccountTrade;
    await database.transaction(
      'rw',
      [
        database.accountTrades,
        database.accounts,
        database.accountFundingAllocations,
        database.syncConflicts,
      ],
      async () => {
        if (resolution === 'keep_remote') {
          const isRemoteUndoneOrCompeting =
            remoteTrade.deletedAt !== null ||
            (remoteTrade.id !== localTrade.id &&
              remoteTrade.outgoingAccountId === localTrade.outgoingAccountId);

          if (localTrade.serverVersion === null || isRemoteUndoneOrCompeting) {
            // Discard local active trade branch cleanly & restore outgoing account when remote is undone or replaced
            if (remoteTrade.id !== localTrade.id) {
              await database.accountTrades.delete(localTrade.id);
            } else {
              await database.accountTrades.put({
                ...remoteTrade,
                syncStatus: 'synced',
                serverVersion: remoteTrade.version,
                lastSyncedAt: now,
              });
            }

            const locIn = await database.accounts.get(localTrade.incomingAccountId);
            if (locIn) {
              if (locIn.serverVersion === null) {
                await database.accounts.delete(locIn.id);
              } else {
                await database.accounts.put({
                  ...locIn,
                  deletedAt: remoteTrade.deletedAt ?? now,
                  updatedAt: now,
                  syncStatus: 'synced',
                  lastSyncedAt: now,
                });
              }
            }

            const allocs = await database.accountFundingAllocations
              .where('tradeId')
              .equals(localTrade.id)
              .toArray();
            for (const al of allocs) {
              await database.accountFundingAllocations.delete(al.id);
            }

            const locOut = await database.accounts.get(localTrade.outgoingAccountId);
            if (
              locOut &&
              locOut.status === 'traded' &&
              (remoteTrade.deletedAt !== null || remoteTrade.outgoingAccountId === locOut.id)
            ) {
              await database.accounts.put({
                ...locOut,
                status: 'unsold',
                tradedAt: null,
                tradeChainId:
                  (locOut.tradeType ?? 'purchased') === 'purchased' ? null : locOut.tradeChainId,
                syncStatus: 'synced',
                lastSyncedAt: now,
              });
            }

            if (remoteTrade.id !== localTrade.id) {
              await database.accountTrades.put({
                ...remoteTrade,
                syncStatus: 'synced',
                serverVersion: remoteTrade.version,
                lastSyncedAt: now,
              });
            }
          } else {
            await database.accountTrades.put({
              ...remoteTrade,
              syncStatus: 'synced',
              serverVersion: remoteTrade.version,
              lastSyncedAt: now,
            });

            if (localTrade.deletedAt !== null) {
              const locIn = await database.accounts.get(remoteTrade.incomingAccountId);
              if (locIn) {
                await database.accounts.put({
                  ...locIn,
                  deletedAt: null,
                  updatedAt: now,
                  syncStatus: 'synced',
                  lastSyncedAt: now,
                });
              }

              const locOut = await database.accounts.get(remoteTrade.outgoingAccountId);
              if (locOut && locOut.status === 'unsold') {
                await database.accounts.put({
                  ...locOut,
                  status: 'traded',
                  tradedAt: remoteTrade.tradedAt,
                  tradeChainId: remoteTrade.chainId,
                  updatedAt: now,
                  syncStatus: 'synced',
                  lastSyncedAt: now,
                });
              }

              const allocs = await database.accountFundingAllocations
                .where('tradeId')
                .equals(remoteTrade.id)
                .toArray();
              for (const al of allocs) {
                await database.accountFundingAllocations.put({
                  ...al,
                  deletedAt: null,
                  updatedAt: now,
                  syncStatus: 'synced',
                  lastSyncedAt: now,
                });
              }
            }
          }
        } else {
          // Never allow keep_local to reactivate an undone trade or override a competing trade
          if (remoteTrade.deletedAt !== null) {
            throw new Error(
              'This trade was already undone on the cloud and cannot be reactivated. Choose Keep Cloud Version.',
            );
          }
          if (remoteTrade.outgoingAccountId === localTrade.outgoingAccountId && remoteTrade.id !== localTrade.id) {
            throw new Error(
              'Another device already traded this account. Choose Keep Cloud Version to stay consistent.',
            );
          }
          await database.accountTrades.put({
            ...localTrade,
            version: Math.max(localTrade.version, remoteTrade.version) + 1,
            updatedAt: now,
            syncStatus: 'pending',
            serverVersion: remoteTrade.version,
          });
        }
        await database.syncConflicts.delete(conflictId);
      },
    );
    return;
  }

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
  } else if (conflict.entityType === 'opening_balance') {
    const localOb = conflict.localRecord as OpeningBalance;
    const remoteOb = conflict.remoteRecord as OpeningBalance;
    const localSrcForMeta =
      localOb.convertedFromId && localOb.convertedFromType
        ? localOb.convertedFromType === 'income'
          ? await database.otherIncomes.get(localOb.convertedFromId)
          : await database.expenses.get(localOb.convertedFromId)
        : undefined;
    const meta = getOpeningBalanceConflictMeta(
      conflict,
      localSrcForMeta?.amountMinor ?? null,
    );
    const {
      isCompetingRemote,
      isRemotePlaceholder,
      hasLocalConversion,
      hasRemoteConversion,
    } = meta;

    await database.transaction(
      'rw',
      [
        database.openingBalances,
        database.otherIncomes,
        database.expenses,
        database.syncConflicts,
      ],
      async () => {
        if (resolution === 'keep_remote') {
          if (meta.requiresConfirmOnKeepRemote && !options?.confirmSemanticChange) {
            throw new Error(
              'Keeping the cloud version will cancel this pending conversion and restore the original income/expense record. Confirm explicitly after reviewing cash impact.',
            );
          }

          if (remoteOb.id !== localOb.id || isRemotePlaceholder) {
            if (localOb.serverVersion === null) {
              await database.openingBalances.delete(localOb.id);
              if (localOb.convertedFromId && localOb.convertedFromType) {
                if (localOb.convertedFromType === 'income') {
                  const src = await database.otherIncomes.get(localOb.convertedFromId);
                  if (src && src.deletedAt) {
                    if (conflict.remoteSourceDeleted) {
                      await database.otherIncomes.put({
                        ...src,
                        version: Math.max(
                          src.version,
                          conflict.remoteSourceVersion ?? src.version,
                        ),
                        serverVersion:
                          conflict.remoteSourceVersion ?? src.serverVersion,
                        syncStatus: 'synced',
                        lastSyncedAt: now,
                      });
                    } else {
                      const remSrc = conflict.remoteSourceRecord as
                        | OtherIncome
                        | null
                        | undefined;
                      await database.otherIncomes.put({
                        ...(remSrc ?? src),
                        deletedAt: null,
                        updatedAt: remSrc ? remSrc.updatedAt : now,
                        version: remSrc ? remSrc.version : src.version + 1,
                        serverVersion:
                          remSrc?.version ??
                          conflict.remoteSourceVersion ??
                          src.serverVersion,
                        syncStatus:
                          remSrc || src.serverVersion !== null ? 'synced' : 'pending',
                        lastSyncedAt:
                          remSrc || src.serverVersion !== null ? now : src.lastSyncedAt,
                      });
                    }
                  }
                } else {
                  const src = await database.expenses.get(localOb.convertedFromId);
                  if (src && src.deletedAt) {
                    if (conflict.remoteSourceDeleted) {
                      await database.expenses.put({
                        ...src,
                        version: Math.max(
                          src.version,
                          conflict.remoteSourceVersion ?? src.version,
                        ),
                        serverVersion:
                          conflict.remoteSourceVersion ?? src.serverVersion,
                        syncStatus: 'synced',
                        lastSyncedAt: now,
                      });
                    } else {
                      const remSrc = conflict.remoteSourceRecord as
                        | Expense
                        | null
                        | undefined;
                      await database.expenses.put({
                        ...(remSrc ?? src),
                        deletedAt: null,
                        updatedAt: remSrc ? remSrc.updatedAt : now,
                        version: remSrc ? remSrc.version : src.version + 1,
                        serverVersion:
                          remSrc?.version ??
                          conflict.remoteSourceVersion ??
                          src.serverVersion,
                        syncStatus:
                          remSrc || src.serverVersion !== null ? 'synced' : 'pending',
                        lastSyncedAt:
                          remSrc || src.serverVersion !== null ? now : src.lastSyncedAt,
                      });
                    }
                  }
                }
              }
            } else {
              await database.openingBalances.put({
                ...localOb,
                deletedAt: now,
                syncStatus: 'synced',
                lastSyncedAt: now,
              });
            }
          }
          if (!isRemotePlaceholder) {
            await database.openingBalances.put({
              ...remoteOb,
              syncStatus: 'synced',
              serverVersion: remoteOb.version,
              lastSyncedAt: now,
            });
          }
        } else {
          // keep_local
          if (meta.turnsIntoStandaloneOnKeepLocal && !options?.confirmSemanticChange) {
            throw new Error(
              'The original record was deleted on the cloud. Confirm explicitly to save a standalone Opening Balance instead of a conversion.',
            );
          }

          if (meta.replacesCompetingConversionOnKeepLocal && !options?.confirmSemanticChange) {
            throw new Error(
              'Replacing a competing Opening Balance changes active balance baselines and conversion tracking. Confirm explicitly to proceed.',
            );
          }

          if (meta.requiresRemoteSourceActionOnKeepLocal && !options?.competingRemoteSourceAction) {
            throw new Error(
              'Choose whether to restore the cloud conversion’s original record or keep it retired before replacing.',
            );
          }

          if (meta.remoteSourceEditedAmount && !options?.confirmSemanticChange) {
            throw new Error(
              'The original record amount was modified on the cloud. Confirm explicitly before overriding it with this conversion.',
            );
          }

          if (isCompetingRemote) {
            if (hasLocalConversion || hasRemoteConversion) {
              // Retire or reverse the competing cloud OB first, keeping localOb's true conversion identity intact!
              const shouldReverseRemote =
                hasRemoteConversion &&
                options?.competingRemoteSourceAction === 'restore_source';

              await database.openingBalances.put({
                ...remoteOb,
                deletedAt: now,
                conversionReversedAt: shouldReverseRemote ? now : null,
                operationId: generateRecordId(),
                version: remoteOb.version + 1,
                serverVersion: remoteOb.version,
                updatedAt: now,
                syncStatus: 'pending',
              });

              if (shouldReverseRemote && remoteOb.convertedFromId && remoteOb.convertedFromType) {
                if (remoteOb.convertedFromType === 'income') {
                  const rSrc = await database.otherIncomes.get(remoteOb.convertedFromId);
                  if (rSrc) {
                    await database.otherIncomes.put({
                      ...rSrc,
                      deletedAt: null,
                      updatedAt: now,
                      version: rSrc.version + 1,
                      syncStatus: 'synced',
                      lastSyncedAt: now,
                    });
                  }
                } else {
                  const rSrc = await database.expenses.get(remoteOb.convertedFromId);
                  if (rSrc) {
                    await database.expenses.put({
                      ...rSrc,
                      deletedAt: null,
                      updatedAt: now,
                      version: rSrc.version + 1,
                      syncStatus: 'synced',
                      lastSyncedAt: now,
                    });
                  }
                }
              }

              if (hasLocalConversion && conflict.remoteSourceDeleted) {
                await database.openingBalances.put({
                  ...localOb,
                  convertedFromType: null,
                  convertedFromId: null,
                  operationId: generateRecordId(),
                  updatedAt: now,
                  syncStatus: 'pending',
                });
              } else {
                if (
                  hasLocalConversion &&
                  conflict.remoteSourceVersion !== undefined &&
                  conflict.remoteSourceVersion !== null
                ) {
                  if (localOb.convertedFromType === 'income') {
                    const src = await database.otherIncomes.get(localOb.convertedFromId!);
                    if (src) {
                      await database.otherIncomes.put({
                        ...src,
                        serverVersion: conflict.remoteSourceVersion,
                        version: Math.max(src.version, conflict.remoteSourceVersion + 1),
                        syncStatus: 'pending',
                      });
                    }
                  } else {
                    const src = await database.expenses.get(localOb.convertedFromId!);
                    if (src) {
                      await database.expenses.put({
                        ...src,
                        serverVersion: conflict.remoteSourceVersion,
                        version: Math.max(src.version, conflict.remoteSourceVersion + 1),
                        syncStatus: 'pending',
                      });
                    }
                  }
                }
                await database.openingBalances.put({
                  ...localOb,
                  operationId: generateRecordId(),
                  updatedAt: now,
                  syncStatus: 'pending',
                });
              }
            } else {
              // Both localOb and remoteOb are standalone (non-converted) OBs
              if (localOb.serverVersion === null) {
                await database.openingBalances.delete(localOb.id);
              }
              await database.openingBalances.put({
                ...remoteOb,
                amountMinor: localOb.amountMinor,
                effectiveAt: localOb.effectiveAt,
                remark: localOb.remark,
                operationId: generateRecordId(),
                version: remoteOb.version + 1,
                serverVersion: remoteOb.version,
                updatedAt: now,
                syncStatus: 'pending',
              });
            }
          } else if (
            localOb.serverVersion === null &&
            localOb.convertedFromId &&
            localOb.convertedFromType
          ) {
            if (conflict.remoteSourceDeleted) {
              await database.openingBalances.put({
                ...localOb,
                convertedFromType: null,
                convertedFromId: null,
                operationId: generateRecordId(),
                updatedAt: now,
                syncStatus: 'pending',
              });
            } else if (
              conflict.remoteSourceVersion !== undefined &&
              conflict.remoteSourceVersion !== null
            ) {
              if (localOb.convertedFromType === 'income') {
                const src = await database.otherIncomes.get(localOb.convertedFromId);
                if (src) {
                  await database.otherIncomes.put({
                    ...src,
                    serverVersion: conflict.remoteSourceVersion,
                    version: Math.max(src.version, conflict.remoteSourceVersion + 1),
                    syncStatus: 'pending',
                  });
                }
              } else {
                const src = await database.expenses.get(localOb.convertedFromId);
                if (src) {
                  await database.expenses.put({
                    ...src,
                    serverVersion: conflict.remoteSourceVersion,
                    version: Math.max(src.version, conflict.remoteSourceVersion + 1),
                    syncStatus: 'pending',
                  });
                }
              }
              await database.openingBalances.put({
                ...localOb,
                operationId: generateRecordId(),
                updatedAt: now,
                syncStatus: 'pending',
              });
            } else {
              await applyToTable(database.openingBalances, localOb, remoteOb);
            }
          } else {
            await applyToTable(database.openingBalances, localOb, remoteOb);
          }
        }
        await database.syncConflicts.delete(conflictId);
      },
    );
    return;
  } else if (conflict.entityType === 'loan_repayment') {
    await applyToTable(
      database.loanRepayments,
      conflict.localRecord as LoanRepayment,
      conflict.remoteRecord as LoanRepayment,
    );
  }

  await database.syncConflicts.delete(conflictId);
}
