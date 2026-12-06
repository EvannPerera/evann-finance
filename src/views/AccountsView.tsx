import { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Edit3,
  History,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useFinance, type AccountsFilter } from '../context/FinanceContext';
import { deleteAccount, undoAccountSale } from '../db/database';
import {
  canTradeAccount,
  getAccountFundingBreakdown,
  getAccountProfitMinor,
  isResoldAccount,
  isTradeInAccount,
  isTradedAccount,
} from '../lib/calculations';
import { formatCurrency } from '../lib/currency';
import { formatLocalDateTime } from '../lib/dates';
import type { CodmAccount } from '../types/finance';

export function AccountsView() {
  const {
    accounts,
    accountTrades,
    loans,
    accountFundingAllocations,
    accountsFilter,
    setAccountsFilter,
    setModal,
  } = useFinance();
  const [search, setSearch] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CodmAccount | null>(null);
  const [confirmUndo, setConfirmUndo] = useState<CodmAccount | null>(null);

  const tradeById = useMemo(
    () => new Map(accountTrades.map((t) => [t.id, t])),
    [accountTrades],
  );

  const counts = useMemo(() => {
    let unsold = 0;
    let sold = 0;
    let resold = 0;
    let tradeIn = 0;
    let traded = 0;
    let unsoldCapitalMinor = 0;
    for (const acc of accounts) {
      if (isResoldAccount(acc)) {
        resold += 1;
      } else {
        if (isTradeInAccount(acc)) tradeIn += 1;
        if (acc.status === 'traded') {
          traded += 1;
        } else if (acc.status === 'unsold') {
          unsold += 1;
          unsoldCapitalMinor += acc.purchaseAmountMinor;
        } else {
          sold += 1;
        }
      }
    }
    return {
      all: accounts.length,
      unsold,
      sold,
      resold,
      tradeIn,
      traded,
      unsoldCapitalMinor,
    };
  }, [accounts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((acc) => {
      const resold = isResoldAccount(acc);
      if (accountsFilter === 'unsold' && (resold || acc.status !== 'unsold')) {
        return false;
      }
      if (accountsFilter === 'sold' && (resold || acc.status !== 'sold')) {
        return false;
      }
      if (accountsFilter === 'resold' && !resold) {
        return false;
      }
      if (accountsFilter === 'trade_in' && !isTradeInAccount(acc)) {
        return false;
      }
      if (accountsFilter === 'traded' && !isTradedAccount(acc)) {
        return false;
      }
      if (q && !acc.remark.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [accounts, accountsFilter, search]);

  const tabs: Array<{ id: AccountsFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'unsold', label: 'Unsold', count: counts.unsold },
    { id: 'sold', label: 'Sold', count: counts.sold },
    { id: 'resold', label: 'Resold', count: counts.resold },
    { id: 'trade_in', label: 'Trade-In', count: counts.tradeIn },
    { id: 'traded', label: 'Traded', count: counts.traded },
  ];

  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">
            CODM Accounts
          </h2>
          <p className="tabular-nums break-words text-xs text-slate-500 dark:text-slate-400">
            Unsold capital: {formatCurrency(counts.unsoldCapitalMinor)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setModal({ type: 'resell_account' })}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-indigo-600 px-3 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 active:scale-95"
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>Resell</span>
          </button>
          <button
            type="button"
            onClick={() => setModal({ type: 'buy_account' })}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-emerald-600 px-3.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 active:scale-95"
          >
            <Plus className="h-4 w-4" />
            <span>Buy Account</span>
          </button>
        </div>
      </div>

      {/* Filter Pills */}
      {actionError && (
        <p
          role="alert"
          className="rounded-2xl bg-rose-500/10 px-4 py-2.5 text-xs font-medium text-rose-600 dark:text-rose-400"
        >
          {actionError}
        </p>
      )}
      <div className="grid grid-cols-3 gap-1 rounded-2xl border border-slate-200 bg-white p-1 sm:grid-cols-6 dark:border-slate-800 dark:bg-[#111827]">
        {tabs.map((tab) => {
          const active = accountsFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setAccountsFilter(tab.id)}
              className={`min-h-[40px] min-w-0 truncate rounded-xl px-1 text-[11px] font-semibold transition sm:px-2 sm:text-xs ${
                active
                  ? 'bg-slate-900 text-white shadow-xs dark:bg-emerald-600 dark:text-white'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          );
        })}
      </div>

      {/* Search Bar */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          aria-label="Search accounts by remark"
          placeholder="Search accounts by remark..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-h-[46px] w-full rounded-2xl border border-slate-200 bg-white pr-10 pl-10 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-[#111827] dark:text-slate-100"
        />
        {search && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearch('')}
            className="absolute top-1/2 right-2.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-600"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Account List */}
      {filtered.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white px-5 py-10 text-center dark:border-slate-800 dark:bg-[#111827]">
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            No matching accounts
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {search
              ? 'Try another search remark or switch filters.'
              : 'Tap "Buy Account" or "Resell" to record a CODM account transaction.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((acc) => {
            const profitMinor = getAccountProfitMinor(acc);
            const resold = isResoldAccount(acc);
            const tradeIn = isTradeInAccount(acc);
            const traded = isTradedAccount(acc);
            const isSold = resold || acc.status === 'sold';
            const tradable = canTradeAccount(acc);
            const outgoingTrade = traded
              ? accountTrades.find((t) => t.outgoingAccountId === acc.id)
              : undefined;
            const sourceTrade = acc.sourceTradeId
              ? tradeById.get(acc.sourceTradeId)
              : undefined;
            const funding = getAccountFundingBreakdown(
              acc,
              accountFundingAllocations,
              loans,
            );

            return (
              <article
                key={acc.id}
                className="rounded-3xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-[#111827]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-base font-semibold text-slate-900 dark:text-slate-50">
                        {acc.remark}
                      </h3>
                      {resold ? (
                        <span className="rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                          Resold
                        </span>
                      ) : traded ? (
                        <span className="rounded-full bg-slate-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          Traded
                        </span>
                      ) : (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            isSold
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {isSold ? 'Sold' : 'Unsold'}
                        </span>
                      )}
                      {tradeIn && (
                        <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-700 dark:text-cyan-300">
                          Trade-In
                        </span>
                      )}
                      {!resold && funding.fundingSource !== 'personal' && (
                        <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                          {funding.fundingSource === 'borrowed' ? 'Borrowed' : 'Mixed Funds'}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {resold ? 'Resold' : tradeIn ? 'Received via Trade' : 'Bought'}{' '}
                      {formatLocalDateTime(acc.purchasedAt)}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {acc.tradeChainId && (
                      <button
                        type="button"
                        aria-label={`Trade history for ${acc.remark}`}
                        onClick={() =>
                          setModal({
                            type: 'trade_history',
                            chainId: acc.tradeChainId!,
                            accountId: acc.id,
                          })
                        }
                        className="flex h-10 w-10 items-center justify-center rounded-xl text-cyan-600 transition hover:bg-cyan-500/10 dark:text-cyan-400"
                      >
                        <History className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Edit ${acc.remark}`}
                      onClick={() => {
                        setActionError(null);
                        setModal({ type: 'edit_account', account: acc });
                      }}
                      className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    {!traded && !tradeIn && (
                      <button
                        type="button"
                        aria-label={`Delete ${acc.remark}`}
                        onClick={() => {
                          setActionError(null);
                          setConfirmDelete(acc);
                        }}
                        className="flex h-10 w-10 items-center justify-center rounded-xl text-rose-500 transition hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 rounded-2xl bg-slate-50 p-3 text-xs dark:bg-slate-900/70">
                  <div className="min-w-0">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      {resold
                        ? 'Supplier Cost'
                        : tradeIn
                          ? 'Carrying Cost'
                          : 'Purchase Price'}
                    </span>
                    <span className="tabular-nums break-words font-semibold text-slate-900 dark:text-slate-100">
                      {formatCurrency(acc.purchaseAmountMinor)}
                    </span>
                    {!resold &&
                      acc.estimatedValueMinor !== null &&
                      acc.estimatedValueMinor !== undefined && (
                        <span className="tabular-nums mt-0.5 block text-[11px] text-cyan-700 dark:text-cyan-300">
                          Est. Value: {formatCurrency(acc.estimatedValueMinor)}
                        </span>
                      )}
                    {!resold && funding.borrowedMinor > 0 && (
                      <span className="tabular-nums mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                        Personal {formatCurrency(funding.personalMinor)} · Borrowed{' '}
                        {formatCurrency(funding.borrowedMinor)}
                        {funding.items.length > 0
                          ? ` (${funding.items
                              .map((i) => i.loan?.lenderName)
                              .filter(Boolean)
                              .join(', ')})`
                          : ''}
                      </span>
                    )}
                  </div>

                  {isSold && acc.sellingAmountMinor !== null ? (
                    <div className="min-w-0">
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        Selling Price
                      </span>
                      <span className="tabular-nums break-words font-semibold text-emerald-600 dark:text-emerald-400">
                        {formatCurrency(acc.sellingAmountMinor)}
                      </span>
                    </div>
                  ) : traded ? (
                    <div className="flex min-w-0 items-center justify-end">
                      {acc.tradeChainId && (
                        <button
                          type="button"
                          onClick={() =>
                            setModal({
                              type: 'trade_history',
                              chainId: acc.tradeChainId!,
                              accountId: acc.id,
                            })
                          }
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-3 text-xs font-semibold text-cyan-700 transition hover:bg-cyan-500/20 dark:text-cyan-300"
                        >
                          <History className="h-3.5 w-3.5 shrink-0" />
                          <span>Trade History</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                      {tradable && (
                        <button
                          type="button"
                          onClick={() => setModal({ type: 'trade_account', account: acc })}
                          className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-2.5 text-xs font-semibold text-cyan-700 transition hover:bg-cyan-500/20 active:scale-95 dark:text-cyan-300"
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" />
                          <span>Trade</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setModal({ type: 'sell_account', account: acc })}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white transition hover:bg-emerald-500 active:scale-95"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Mark as Sold</span>
                      </button>
                    </div>
                  )}
                </div>

                {traded && outgoingTrade && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="truncate">
                      Traded {formatLocalDateTime(outgoingTrade.tradedAt)} ·{' '}
                      {outgoingTrade.cashReceivedMinor > 0
                        ? `+${formatCurrency(outgoingTrade.cashReceivedMinor)} cash`
                        : outgoingTrade.cashPaidMinor > 0
                          ? `-${formatCurrency(outgoingTrade.cashPaidMinor)} paid`
                          : 'Direct swap'}
                    </span>
                    {outgoingTrade.realizedProfitMinor > 0 && (
                      <span className="tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                        Realized {formatCurrency(outgoingTrade.realizedProfitMinor, { showSign: true })}
                      </span>
                    )}
                  </div>
                )}

                {sourceTrade && acc.status === 'unsold' && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>Received in trade chain</span>
                    {acc.tradeChainId && (
                      <button
                        type="button"
                        onClick={() =>
                          setModal({
                            type: 'trade_history',
                            chainId: acc.tradeChainId!,
                            accountId: acc.id,
                          })
                        }
                        className="text-[11px] font-semibold text-cyan-600 hover:underline dark:text-cyan-400"
                      >
                        View Trade History
                      </button>
                    )}
                  </div>
                )}

                {isSold && profitMinor !== null && acc.soldAt && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      {!resold && (
                        <span className="text-slate-500 dark:text-slate-400">
                          Sold {formatLocalDateTime(acc.soldAt)} ·{' '}
                        </span>
                      )}
                      <span
                        className={`tabular-nums break-words font-semibold ${
                          profitMinor >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {profitMinor >= 0 ? 'Profit ' : 'Loss '}
                        {formatCurrency(profitMinor, { showSign: true })}
                      </span>
                    </div>

                    {!resold && (
                      <button
                        type="button"
                        onClick={() => setConfirmUndo(acc)}
                        className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl border border-slate-200 px-2.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Undo Sale</span>
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Delete account record?"
        description={
          confirmDelete
            ? `Are you sure you want to delete "${confirmDelete.remark}"? This will update your reports.`
            : ''
        }
        confirmLabel="Delete"
        destructive={true}
        onConfirm={() => {
          if (confirmDelete) {
            void deleteAccount(confirmDelete.id).catch((err: unknown) => {
              setActionError(
                err instanceof Error ? err.message : 'Unable to delete account.',
              );
            });
          }
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />

      <ConfirmDialog
        open={confirmUndo !== null}
        title="Undo account sale?"
        description={
          confirmUndo
            ? `Revert "${confirmUndo.remark}" back to Unsold status and remove its sale amount and profit?`
            : ''
        }
        confirmLabel="Undo Sale"
        destructive={false}
        onConfirm={() => {
          if (confirmUndo) {
            void undoAccountSale(confirmUndo.id);
          }
          setConfirmUndo(null);
        }}
        onCancel={() => setConfirmUndo(null)}
      />
    </div>
  );
}
