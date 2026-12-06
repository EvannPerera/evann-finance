import { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  BadgeDollarSign,
  Check,
  Edit3,
  Landmark,
  RotateCcw,
  X,
} from 'lucide-react';
import { useFinance } from '../../context/FinanceContext';
import { undoAccountTrade, updateAccountTradeMetadata } from '../../db/database';
import { buildTradeChainSummary } from '../../lib/calculations';
import { formatCurrency, minorToInputValue, parseCurrencyInput } from '../../lib/currency';
import { formatLocalDateTime } from '../../lib/dates';
import type { AccountTrade } from '../../types/finance';
import { ConfirmDialog } from '../ConfirmDialog';
import { KeyboardAwareModal } from './KeyboardAwareModal';

export function TradeHistoryModal() {
  const {
    activeDb,
    modal,
    setModal,
    accounts,
    accountTrades,
    accountFundingAllocations,
    loans,
  } = useFinance();

  const [editingTradeId, setEditingTradeId] = useState<string | null>(null);
  const [editNotes, setEditNotes] = useState('');
  const [editEstVal, setEditEstVal] = useState('');
  const [confirmUndoTrade, setConfirmUndoTrade] = useState<AccountTrade | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chainSummary = useMemo(() => {
    if (modal?.type !== 'trade_history') return null;
    return buildTradeChainSummary(
      modal.chainId,
      accounts,
      accountTrades,
      accountFundingAllocations,
      loans,
    );
  }, [modal, accounts, accountTrades, accountFundingAllocations, loans]);

  if (modal?.type !== 'trade_history') {
    return null;
  }

  const handleClose = () => {
    setEditingTradeId(null);
    setConfirmUndoTrade(null);
    setError(null);
    setModal(null);
  };

  const startEditStep = (trade: AccountTrade) => {
    setError(null);
    setEditingTradeId(trade.id);
    setEditNotes(trade.notes ?? '');
    setEditEstVal(
      trade.estimatedIncomingValueMinor !== null &&
        trade.estimatedIncomingValueMinor !== undefined
        ? minorToInputValue(trade.estimatedIncomingValueMinor)
        : '',
    );
  };

  const saveEditStep = async (trade: AccountTrade) => {
    setError(null);
    let estMinor: number | null = null;
    if (editEstVal.trim()) {
      const parsed = parseCurrencyInput(editEstVal, { allowZero: true });
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      estMinor = parsed.valueMinor;
    }

    setBusy(true);
    try {
      await updateAccountTradeMetadata(
        {
          id: trade.id,
          notes: editNotes.trim(),
          estimatedIncomingValueMinor: estMinor,
        },
        activeDb,
      );
      setEditingTradeId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update trade notes.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmUndo = async () => {
    if (!confirmUndoTrade) return;
    setError(null);
    setBusy(true);
    try {
      await undoAccountTrade(confirmUndoTrade.id, activeDb);
      setConfirmUndoTrade(null);
      if (chainSummary && chainSummary.steps.length <= 1) {
        handleClose();
      }
    } catch (err) {
      setConfirmUndoTrade(null);
      setError(err instanceof Error ? err.message : 'Unable to undo trade.');
    } finally {
      setBusy(false);
    }
  };

  const latestStep =
    chainSummary && chainSummary.steps.length > 0
      ? chainSummary.steps[chainSummary.steps.length - 1]
      : null;
  const currentAccount = chainSummary?.currentAccount ?? null;
  const canUndoLatest =
    Boolean(latestStep) &&
    currentAccount !== null &&
    currentAccount.status === 'unsold';

  return (
    <>
      <KeyboardAwareModal
        open={true}
        onClose={handleClose}
        labelledBy="trade-history-title"
        variant="sheet"
        maxWidthClass="max-w-lg"
        header={
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-600 dark:text-cyan-400">
                <ArrowRightLeft className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2
                  id="trade-history-title"
                  className="truncate text-lg font-semibold text-slate-900 dark:text-slate-50"
                >
                  Trade Chain History
                </h2>
                {chainSummary && (
                  <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                    {chainSummary.steps.length}{' '}
                    {chainSummary.steps.length === 1 ? 'trade' : 'trades'} ·{' '}
                    {currentAccount?.status === 'sold'
                      ? 'Completed (Sold)'
                      : 'Active Ownership'}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close trade history"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        }
        footer={
          currentAccount && currentAccount.status === 'unsold' ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() =>
                  setModal({ type: 'trade_account', account: currentAccount })
                }
                className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-1.5 rounded-2xl bg-cyan-600 px-3 text-xs font-semibold text-white transition hover:bg-cyan-500"
              >
                <ArrowRightLeft className="h-4 w-4" />
                <span>Trade Further</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setModal({ type: 'sell_account', account: currentAccount })
                }
                className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-3 text-xs font-semibold text-white transition hover:bg-emerald-500"
              >
                <BadgeDollarSign className="h-4 w-4" />
                <span>Mark as Sold</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleClose}
              className="min-h-[46px] w-full rounded-2xl border border-slate-200 bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Close
            </button>
          )
        }
      >
        {!chainSummary ? (
          <div className="rounded-2xl bg-slate-50 p-5 text-center text-xs text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
            Trade chain not found.
          </div>
        ) : (
          <div className="space-y-4">
            {/* Chain Financial Summary KPIs */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Total Cash Invested
                </span>
                <span className="tabular-nums mt-0.5 block text-sm font-bold text-slate-900 dark:text-slate-100">
                  {formatCurrency(chainSummary.totalCashInvestedMinor)}
                </span>
                <span className="tabular-nums block text-[10px] text-slate-500 dark:text-slate-400">
                  Orig {formatCurrency(chainSummary.originalPurchaseMinor)} +{' '}
                  {formatCurrency(chainSummary.totalCashPaidInTradesMinor)} extra
                </span>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Cash Recovered + Sale
                </span>
                <span className="tabular-nums mt-0.5 block text-sm font-bold text-emerald-600 dark:text-emerald-400">
                  {formatCurrency(
                    chainSummary.totalCashReceivedInTradesMinor +
                      chainSummary.finalSaleMinor,
                  )}
                </span>
                <span className="tabular-nums block text-[10px] text-slate-500 dark:text-slate-400">
                  Trades {formatCurrency(chainSummary.totalCashReceivedInTradesMinor)}
                  {chainSummary.finalSaleMinor > 0
                    ? ` · Sale ${formatCurrency(chainSummary.finalSaleMinor)}`
                    : ''}
                </span>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Current Carrying Cost
                </span>
                <span className="tabular-nums mt-0.5 block text-sm font-bold text-slate-900 dark:text-slate-100">
                  {currentAccount?.status === 'sold'
                    ? formatCurrency(0)
                    : formatCurrency(chainSummary.currentCarryingCostMinor)}
                </span>
                {currentAccount?.estimatedValueMinor !== null &&
                  currentAccount?.estimatedValueMinor !== undefined && (
                    <span className="tabular-nums block text-[10px] text-cyan-600 dark:text-cyan-400">
                      Est. Value: {formatCurrency(currentAccount.estimatedValueMinor)}
                    </span>
                  )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Realized Chain Profit
                </span>
                <span
                  className={`tabular-nums mt-0.5 block text-sm font-bold ${
                    chainSummary.cumulativeRealizedProfitMinor >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {formatCurrency(chainSummary.cumulativeRealizedProfitMinor, {
                    showSign: true,
                  })}
                </span>
                <span className="tabular-nums block text-[10px] text-slate-500 dark:text-slate-400">
                  Trade P/L {formatCurrency(chainSummary.totalTradeRealizedProfitMinor, { showSign: true })}
                </span>
              </div>
            </div>

            {chainSummary.linkedLoans.length > 0 && (
              <div className="rounded-2xl border border-sky-500/25 bg-sky-500/5 p-3 text-xs">
                <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300">
                  <Landmark className="h-3.5 w-3.5" />
                  <span>Linked Interest-Free Loans Across Chain</span>
                </div>
                <div className="space-y-1">
                  {chainSummary.linkedLoans.map((item, idx) => (
                    <div
                      key={`${item.accountId}:${item.loanId}:${idx}`}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-300">
                        {item.lenderName} ({item.tradeId ? 'Trade Extra' : 'Initial Buy'})
                      </span>
                      <span className="tabular-nums shrink-0 font-semibold text-sky-700 dark:text-sky-300">
                        {formatCurrency(item.allocatedMinor)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="rounded-2xl bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-400"
              >
                {error}
              </p>
            )}

            {/* Step-by-step Chain Timeline */}
            <div className="space-y-2.5">
              {/* Origin Purchase */}
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/80">
                {chainSummary.originAccount ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        Origin Purchase
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {formatLocalDateTime(chainSummary.originAccount.purchasedAt)}
                      </span>
                    </div>
                    <p className="mt-1.5 font-semibold text-slate-900 dark:text-slate-100">
                      {chainSummary.originAccount.remark}
                    </p>
                    <p className="tabular-nums mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Initial Cost: {formatCurrency(chainSummary.originAccount.purchaseAmountMinor)} ·{' '}
                      Funding: {chainSummary.originAccount.fundingSource ?? 'personal'}
                    </p>
                  </>
                ) : (
                  <p className="text-slate-500 dark:text-slate-400">Origin Purchase</p>
                )}
              </div>

              {/* Trades */}
              {chainSummary.steps.map((stepItem, index) => {
                const { trade, outgoingAccount, incomingAccount } = stepItem;
                const isLatest = index === chainSummary.steps.length - 1;
                const isEditingThis = editingTradeId === trade.id;

                return (
                  <div
                    key={trade.id}
                    className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/80"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-full bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-700 dark:text-cyan-300">
                        Trade #{index + 1} ·{' '}
                        {trade.tradeMode === 'receive_cash'
                          ? 'Cash Received'
                          : trade.tradeMode === 'pay_cash'
                            ? 'Extra Cash Paid'
                            : 'Direct Swap'}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {formatLocalDateTime(trade.tradedAt)}
                      </span>
                    </div>

                    <p className="mt-1.5 font-semibold text-slate-900 dark:text-slate-100">
                      {outgoingAccount?.remark ?? 'Account'} →{' '}
                      {incomingAccount?.remark ?? 'Trade-In'}
                    </p>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="tabular-nums">
                        Cost {formatCurrency(trade.outgoingCarryingCostMinor)} →{' '}
                        {formatCurrency(trade.incomingCarryingCostMinor)}
                      </span>
                      {trade.cashReceivedMinor > 0 && (
                        <span className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                          +{formatCurrency(trade.cashReceivedMinor)} cash
                        </span>
                      )}
                      {trade.cashPaidMinor > 0 && (
                        <span className="tabular-nums font-semibold text-rose-600 dark:text-rose-400">
                          -{formatCurrency(trade.cashPaidMinor)} paid ({trade.extraFundingSource})
                        </span>
                      )}
                      {trade.realizedProfitMinor > 0 && (
                        <span className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                          Profit {formatCurrency(trade.realizedProfitMinor, { showSign: true })}
                        </span>
                      )}
                    </div>

                    {isEditingThis ? (
                      <div className="mt-3 space-y-2 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/70">
                        <input
                          type="text"
                          aria-label="Edit trade notes"
                          placeholder="Trade notes..."
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        />
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label="Edit estimated incoming value"
                          placeholder="Estimated market value (optional LKR)"
                          value={editEstVal}
                          onChange={(e) => setEditEstVal(e.target.value)}
                          className="tabular-nums min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingTradeId(null)}
                            className="min-h-[38px] flex-1 rounded-xl border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void saveEditStep(trade)}
                            className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2 text-xs font-semibold text-white"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Save</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {(trade.notes || trade.estimatedIncomingValueMinor !== null) && (
                          <div className="mt-2 space-y-0.5 rounded-xl bg-slate-50 px-2.5 py-2 text-[11px] text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
                            {trade.estimatedIncomingValueMinor !== null && (
                              <p className="tabular-nums">
                                Est. Incoming Value:{' '}
                                {formatCurrency(trade.estimatedIncomingValueMinor)}
                              </p>
                            )}
                            {trade.notes && <p>Note: {trade.notes}</p>}
                          </div>
                        )}

                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => startEditStep(trade)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-slate-200 px-2.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit Notes</span>
                          </button>

                          {isLatest && canUndoLatest && (
                            <button
                              type="button"
                              onClick={() => setConfirmUndoTrade(trade)}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 text-[11px] font-semibold text-amber-700 transition hover:bg-amber-500/20 dark:text-amber-300"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Undo Last Trade</span>
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}

              {/* Final Sale Step if completed */}
              {currentAccount?.status === 'sold' && currentAccount.sellingAmountMinor && (
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                      Final Cash Sale
                    </span>
                    {currentAccount.soldAt && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {formatLocalDateTime(currentAccount.soldAt)}
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 font-semibold text-slate-900 dark:text-slate-100">
                    Sold {currentAccount.remark} for{' '}
                    {formatCurrency(currentAccount.sellingAmountMinor)}
                  </p>
                  <p className="tabular-nums mt-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                    Final Sale P/L:{' '}
                    {formatCurrency(
                      currentAccount.sellingAmountMinor - currentAccount.purchaseAmountMinor,
                      { showSign: true },
                    )}{' '}
                    (vs carrying cost {formatCurrency(currentAccount.purchaseAmountMinor)})
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </KeyboardAwareModal>

      <ConfirmDialog
        open={confirmUndoTrade !== null}
        title="Undo Last Trade?"
        description={
          confirmUndoTrade
            ? `This reverses the latest trade, removes the received trade-in account, releases any extra loan allocations attached to that trade, and restores "${chainSummary?.steps[chainSummary.steps.length - 1]?.outgoingAccount?.remark ?? 'previous account'}" to Unsold.`
            : ''
        }
        confirmLabel="Undo Trade"
        destructive={true}
        onConfirm={() => void handleConfirmUndo()}
        onCancel={() => setConfirmUndoTrade(null)}
      />
    </>
  );
}
