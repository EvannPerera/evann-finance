export type SyncStatus = 'pending' | 'synced' | 'conflict';

export type AccountStatus = 'unsold' | 'sold';

export type AccountTradeType = 'purchased' | 'resold';

export type FundingSource = 'personal' | 'borrowed' | 'mixed';

export type LoanStatus = 'active' | 'partially_paid' | 'paid';

export type EntityType =
  | 'account'
  | 'expense'
  | 'income'
  | 'loan'
  | 'loan_repayment'
  | 'account_funding_allocation';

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
  purchaseAmountMinor: number; // Purchase cost for 'purchased', Supplier cost for 'resold'
  purchasedAt: string;
  status: AccountStatus;
  sellingAmountMinor: number | null;
  soldAt: string | null;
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
  amountMinor: number;
}

export type SyncEntityRecord =
  | CodmAccount
  | Expense
  | OtherIncome
  | Loan
  | LoanRepayment
  | AccountFundingAllocation;

export interface SyncConflict {
  id: string; // `${entityType}:${entityId}`
  entityType: EntityType;
  entityId: string;
  localRecord: SyncEntityRecord;
  remoteRecord: SyncEntityRecord;
  localAllocations?: AccountFundingAllocation[];
  remoteAllocations?: AccountFundingAllocation[];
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
  salesRevenueMinor: number; // Combined sales revenue (purchased sales + reselling sales)
  soldCount: number; // Combined sold + resold count
  purchasedCodmProfitMinor: number;
  resoldCodmProfitMinor: number;
  codmProfitMinor: number; // Combined realized CODM profit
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
  unsoldPersonalCapitalMinor: number;
  unsoldBorrowedCapitalMinor: number;
  unsoldInventoryValueMinor: number;
  unsoldInventoryCount: number;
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
  expenses: MetricDelta;
  otherIncome: MetricDelta;
  accountInvestment: MetricDelta;
  salesRevenue: MetricDelta;
}

export type UnifiedTransactionKind =
  | 'account_purchase'
  | 'account_sale'
  | 'account_resale'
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
  unusedBorrowedRepaidMinor?: number;
  otherFundsRepaidMinor?: number;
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
  schemaVersion: 1 | 2 | 3;
  exportedAt: string;
  currency: 'LKR';
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
  loans?: Loan[];
  loanRepayments?: LoanRepayment[];
  accountFundingAllocations?: AccountFundingAllocation[];
}
