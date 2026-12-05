export type SyncStatus = 'pending' | 'synced' | 'conflict';

export type AccountStatus = 'unsold' | 'sold';

export type AccountTradeType = 'purchased' | 'resold';

export type EntityType = 'account' | 'expense' | 'income';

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

export interface SyncConflict {
  id: string; // `${entityType}:${entityId}`
  entityType: EntityType;
  entityId: string;
  localRecord: CodmAccount | Expense | OtherIncome;
  remoteRecord: CodmAccount | Expense | OtherIncome;
  detectedAt: string;
  reason: string;
}

export interface AppSetting {
  key: string;
  value: string;
}

export type ThemeMode = 'dark' | 'light';

export type NavTab = 'home' | 'accounts' | 'transactions' | 'reports';

export interface PeriodSummary {
  accountInvestmentMinor: number; // Personal capital invested in purchased accounts only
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
  netEarningsMinor: number;
  cashFlowMinor: number;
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
  | 'expense'
  | 'income';

export interface UnifiedTransaction {
  id: string;
  sourceId: string;
  kind: UnifiedTransactionKind;
  remark: string;
  amountMinor: number;
  supplierCostMinor?: number;
  signedCashFlowMinor: number;
  profitMinor?: number;
  occurredAt: string;
  syncStatus: SyncStatus;
}

export interface BackupPayload {
  app: 'EvannFinance';
  schemaVersion: 1 | 2;
  exportedAt: string;
  currency: 'LKR';
  accounts: CodmAccount[];
  expenses: Expense[];
  otherIncomes: OtherIncome[];
}
