export type SyncStatus = 'pending' | 'synced' | 'conflict';

export type AccountStatus = 'unsold' | 'sold' | 'traded';

export type AccountTradeType = 'purchased' | 'resold' | 'trade_in';

export type TradeCashMode = 'receive_cash' | 'pay_cash' | 'direct_exchange';

export type FundingSource = 'personal' | 'borrowed' | 'mixed';

export type LoanStatus = 'active' | 'partially_paid' | 'paid';

export type EntityType =
  | 'account'
  | 'expense'
  | 'income'
  | 'opening_balance'
  | 'loan'
  | 'loan_repayment'
  | 'account_funding_allocation'
  | 'account_trade';

export interface BaseRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  version: number;
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  serverVersion: number | null;
}

export interface CodmAccount extends BaseRecord {
  tradeType: AccountTradeType;
  fundingSource: FundingSource;
  remark: string;
  /** Purchase cost for 'purchased', supplier cost for 'resold', carrying cost for 'trade_in' (can be 0). */
  purchaseAmountMinor: number;
  purchasedAt: string;
  status: AccountStatus;
  sellingAmountMinor: number | null;
  soldAt: string | null;
  tradedAt?: string | null;
  tradeChainId?: string | null;
  sourceTradeId?: string | null;
  estimatedValueMinor?: number | null;
  /** Remaining borrowed capital exposure embedded in this account's current carrying cost. */
  carryingBorrowedMinor?: number;
}

export interface Expense extends BaseRecord {
  remark: string;
  amountMinor: number;
  occurredAt: string;
}

export interface OtherIncome extends BaseRecord {
  remark: string;
  amountMinor: number;
  occurredAt: string;
}

export interface OpeningBalance extends BaseRecord {
  amountMinor: number; // Integer minor units; supports positive, zero, or negative
  effectiveAt: string;
  remark: string;
  operationId: string;
  convertedFromType: 'income' | 'expense' | null;
  convertedFromId: string | null;
  conversionReversedAt?: string | null;
}

export interface Loan extends BaseRecord {
  lenderName: string;
  principalAmountMinor: number; // Always zero interest
  remark: string;
  borrowedAt: string;
  dueDate: string | null; // YYYY-MM-DD local calendar date or null
}

export type LoanRepaymentFundingMode = 'other' | 'unused_borrowed' | 'split';

export interface LoanRepayment extends BaseRecord {
  loanId: string;
  amountMinor: number;
  unusedBorrowedMinor: number;
  otherFundsMinor: number;
  remark: string;
  repaidAt: string;
}

export interface AccountFundingAllocation extends BaseRecord {
  accountId: string;
  loanId: string;
  tradeId?: string | null;
  amountMinor: number;
}

export interface AccountTrade extends BaseRecord {
  chainId: string;
  operationId: string;
  outgoingAccountId: string;
  incomingAccountId: string;
  tradeMode: TradeCashMode;
  outgoingCarryingCostMinor: number;
  cashReceivedMinor: number;
  cashPaidMinor: number;
  incomingCarryingCostMinor: number;
  realizedProfitMinor: number;
  extraFundingSource: FundingSource;
  estimatedIncomingValueMinor: number | null;
  notes: string;
  tradedAt: string;
}

export type SyncEntityRecord =
  | CodmAccount
  | Expense
  | OtherIncome
  | OpeningBalance
  | Loan
  | LoanRepayment
  | AccountFundingAllocation
  | AccountTrade;

export interface SyncConflict {
  id: string; // `${entityType}:${entityId}`
  entityType: EntityType;
  entityId: string;
  localRecord: SyncEntityRecord;
  remoteRecord: SyncEntityRecord;
  localAllocations?: AccountFundingAllocation[];
  remoteAllocations?: AccountFundingAllocation[];
  remoteSourceRecord?: OtherIncome | Expense | null;
  remoteSourceVersion?: number | null;
  remoteSourceDeleted?: boolean;
  detectedAt: string;
  reason: string;
}

export interface AppSetting {
  key: string;
  value: string;
}

export type ThemeMode = 'dark' | 'light';

export type NavTab = 'home' | 'accounts' | 'loans' | 'transactions' | 'reports';

export interface PeriodSummary {
  accountInvestmentMinor: number; // Total purchased CODM account cost in period (personal + borrowed)
  personalFundedPurchasesMinor: number;
  borrowedFundedPurchasesMinor: number;
  purchasedCount: number;
  resoldSupplierCostMinor: number; // Supplier payments for resold accounts (cash outflow, not personal investment)
  resoldCount: number;
  tradeCount: number;
  tradeCashReceivedMinor: number;
  tradeCashPaidMinor: number;
  tradePersonalPaidMinor: number;
  tradeBorrowedPaidMinor: number;
  tradeRealizedProfitMinor: number;
  tradeInSaleProfitMinor: number;
  tradeInUnsoldCount: number;
  tradeInUnsoldCarryingCostMinor: number;
  salesRevenueMinor: number; // Combined sales revenue (purchased sales + reselling sales + trade-in sales)
  soldCount: number; // Combined sold + resold count
  purchasedCodmProfitMinor: number;
  resoldCodmProfitMinor: number;
  codmProfitMinor: number; // Combined realized CODM profit (purchased + resold + immediate trade + trade-in sales)
  otherIncomeMinor: number;
  otherIncomeCount: number;
  expensesMinor: number;
  expensesCount: number;
  loansReceivedMinor: number;
  loansReceivedCount: number;
  loanRepaymentsMinor: number;
  loanRepaymentsFromUnusedMinor: number;
  loanRepaymentsFromOtherMinor: number;
  loanRepaymentsCount: number;
  outstandingDebtAsOfPeriodEndMinor: number;
  outstandingLoansCountAsOfPeriodEnd: number;
  netEarningsMinor: number;
  cashFlowMinor: number;
  priorCarryForwardMinor: number;
  openingBalanceEntryInPeriodMinor: number;
  openingCashBalanceMinor: number;
  totalCashReceivedMinor: number;
  totalCashSpentMinor: number;
  closingCashBalanceMinor: number;
  unsoldPersonalCapitalMinor: number;
  unsoldBorrowedCapitalMinor: number;
  unsoldInventoryValueMinor: number;
  unsoldInventoryCount: number;
}

export interface CashBalancePosition {
  availableCashMinor: number;
  unsoldInventoryValueMinor: number;
  unsoldInventoryCount: number;
  outstandingLoanDebtMinor: number;
  outstandingLoansCount: number;
  netFinancialPositionMinor: number;
  activeOpeningBalance: OpeningBalance | null;
  futureScheduledCount: number;
  futureScheduledNetMinor: number;
}

export interface MetricDelta {
  currentMinor: number;
  previousMinor: number;
  diffMinor: number;
  percentChange: number | null;
}

export interface MonthlyComparison {
  codmProfit: MetricDelta;
  netEarnings: MetricDelta;
  cashFlow: MetricDelta;
  closingCashBalance: MetricDelta;
  expenses: MetricDelta;
  otherIncome: MetricDelta;
  accountInvestment: MetricDelta;
  salesRevenue: MetricDelta;
}

export type UnifiedTransactionKind =
  | 'opening_balance'
  | 'account_purchase'
  | 'account_sale'
  | 'account_resale'
  | 'account_trade'
  | 'loan_received'
  | 'loan_repayment'
  | 'expense'
  | 'income';

export interface UnifiedTransaction {
  id: string;
  sourceId: string;
  secondaryId?: string;
  kind: UnifiedTransactionKind;
  remark: string;
  amountMinor: number;
  supplierCostMinor?: number;
  borrowedMinor?: number;
  personalMinor?: number;
  cashReceivedMinor?: number;
  cashPaidMinor?: number;
  carryingCostAfterMinor?: number;
  tradeChainId?: string;
  unusedBorrowedRepaidMinor?: number;
  otherFundsRepaidMinor?: number;
  convertedFromType?: 'income' | 'expense' | null;
  signedCashFlowMinor: number;
  profitMinor?: number;
  occurredAt: string;
  syncStatus: SyncStatus;
}

export interface LoanSummary {
  loan: Loan;
  repaidMinor: number;
  repaidFromUnusedMinor: number;
  repaidFromOtherMinor: number;
  outstandingMinor: number;
  allocatedMinor: number;
  availableMinor: number;
  status: LoanStatus;
  isOverdue: boolean;
  repayments: LoanRepayment[];
  allocations: Array<AccountFundingAllocation & { account?: CodmAccount }>;
}

export interface BackupPayload {
  app: 'EvannFinance';
  schemaVersion: 1 | 2 | 3 | 4 | 5;
  exportedAt: string;
  currency: 'LKR';
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
  openingBalances?: OpeningBalance[];
  loans?: Loan[];
  loanRepayments?: LoanRepayment[];
  accountFundingAllocations?: AccountFundingAllocation[];
  accountTrades?: AccountTrade[];
}
