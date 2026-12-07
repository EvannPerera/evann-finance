import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import {
  convertRecordToOpeningBalance,
  createExpense,
  db,
} from '../db/database';
import * as supabaseMod from '../lib/supabase';

describe('Évann Finance UI integration', () => {
  beforeEach(async () => {
    await db.accounts.clear();
    await db.expenses.clear();
    await db.otherIncomes.clear();
    await db.openingBalances.clear();
    await db.loans.clear();
    await db.loanRepayments.clear();
    await db.accountFundingAllocations.clear();
    await db.accountTrades.clear();
    await db.syncConflicts.clear();
    await db.settings.clear();
    window.localStorage.clear();
  });

  it('supports buying and selling a CODM account, adding an expense, and updating dashboard totals', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Verify local-only mode badge & dashboard quick actions
    expect(await screen.findByText('Local Only')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Buy Account/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resell Account/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Take Loan/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Repay Loan/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add Expense/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add Income/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Unsold Accounts/i })).toBeInTheDocument();

    // 1. Buy Account
    await user.click(screen.getByRole('button', { name: /Buy Account/i }));
    await user.type(screen.getByLabelText('Remark'), 'Mythic Krig');
    await user.type(screen.getByLabelText('Purchase Amount (LKR)'), '10000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Verify Unsold Capital reflects 10,000 LKR
    await waitFor(() => {
      expect(screen.getByText('1 bought this month')).toBeInTheDocument();
    });

    // 2. Navigate to Unsold Accounts via quick action and Mark as Sold
    await user.click(screen.getByRole('button', { name: /Unsold Accounts/i }));
    expect(await screen.findByText('Mythic Krig')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Mark as Sold/i }));
    await user.type(screen.getByLabelText('Selling Amount (LKR)'), '14500');
    // Live profit preview
    expect(screen.getByText('+LKR 4,500')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Switch to Sold filter tab (anchored regex so it never matches "Unsold (1)") and verify sold badge and profit
    const soldTab = await screen.findByRole('button', { name: /^Sold \(1\)$/i });
    await user.click(soldTab);
    await waitFor(() => {
      expect(
        screen.getByText((_content, el) => el?.tagName === 'SPAN' && el.textContent === 'Profit +LKR 4,500'),
      ).toBeInTheDocument();
    });

    // 3. Go Home and add an expense using quick chip
    await user.click(screen.getByRole('button', { name: 'Home' }));
    await user.click(screen.getByRole('button', { name: /Add Expense/i }));
    await user.click(screen.getByRole('button', { name: 'Fuel' }));
    await user.type(screen.getByLabelText('Amount (LKR)'), '1500');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Net Monthly Earnings (4,500 - 1,500 = +LKR 3,000) and Cash Flow (14,500 - 10,000 - 1,500 = +LKR 3,000)
    await waitFor(() => {
      expect(screen.getAllByText('+LKR 3,000')).toHaveLength(2);
    });
  });

  it('records a resold CODM account with live profit preview, Resold badge, zero personal investment, and no Undo Sale', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Resell Account/i }));
    await user.type(screen.getByLabelText('Remark'), 'Resell Mythic BP');
    await user.type(screen.getByLabelText('Supplier Cost (LKR)'), '40000');
    await user.type(screen.getByLabelText('Selling Price (LKR)'), '55000');

    expect(screen.getByText('+LKR 15,000')).toBeInTheDocument();
    expect(screen.getByText(/Personal investment: LKR 0/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Dashboard shows LKR 0 CODM Purchases, LKR 55,000 Sales Revenue, +LKR 15,000 Earnings/Cash Flow, 1 resold
    await waitFor(() => {
      expect(screen.getByText('LKR 55,000')).toBeInTheDocument();
      expect(screen.getByText('1 resold')).toBeInTheDocument();
      expect(screen.getByText('0 bought this month')).toBeInTheDocument();
    });

    // Accounts view shows Resold tab & Resold badge, Supplier Cost, and NO Undo Sale button
    await user.click(screen.getByRole('button', { name: 'Accounts' }));
    const resoldTab = await screen.findByRole('button', { name: /^Resold \(1\)$/i });
    await user.click(resoldTab);

    expect(await screen.findByText('Resell Mythic BP')).toBeInTheDocument();
    expect(screen.getByText('Supplier Cost')).toBeInTheDocument();
    expect(screen.getByText('LKR 40,000')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Undo Sale/i })).not.toBeInTheDocument();
  });

  it('toggles dark/light theme, hides public signup, and shows Safari PWA install instructions in Settings', async () => {
    const configSpy = vi.spyOn(supabaseMod, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseMod, 'getSupabaseClient').mockReturnValue(null);

    try {
      const user = userEvent.setup();
      render(<App />);

      await user.click(screen.getByRole('button', { name: 'Open settings' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Local-Only Mode')).toBeInTheDocument();
      expect(within(dialog).getByText(/Install on iPhone \(Safari\)/i)).toBeInTheDocument();

      // Public registration must not be exposed; login must be available when configured
      expect(within(dialog).queryByText(/Need an account\?/i)).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: /Create Account/i })).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /Sign In/i })).toBeInTheDocument();

      // Toggle theme from dark to light
      await user.click(within(dialog).getByRole('button', { name: /Light Mode/i }));
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    } finally {
      configSpy.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('works in local-only mode without Supabase credentials', async () => {
    const configSpy = vi.spyOn(supabaseMod, 'isSupabaseConfigured').mockReturnValue(false);
    vi.spyOn(supabaseMod, 'getSupabaseClient').mockReturnValue(null);

    try {
      const user = userEvent.setup();
      render(<App />);

      await user.click(screen.getByRole('button', { name: 'Open settings' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Local-Only Mode')).toBeInTheDocument();
      expect(
        within(dialog).getByText(/Supabase credentials are not configured\./i),
      ).toBeInTheDocument();
    } finally {
      configSpy.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('supports taking an interest-free loan, mixed CODM funding, sale with independent profit, partial & full repayment, and reports breakdown', async () => {
    const user = userEvent.setup();
    render(<App />);

    // 1. Take Loan (LKR 50,000 from Kamal)
    await user.click(await screen.findByRole('button', { name: /Take Loan/i }));
    await user.type(screen.getByLabelText('Lender Name'), 'Kamal');
    await user.type(screen.getByLabelText('Loan Amount (LKR)'), '50000');
    await user.type(screen.getByLabelText('Remark (Optional)'), 'CODM capital');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // 2. Buy Account with Mixed Funds (Purchase 80,000 = 50,000 Borrowed + 30,000 Personal)
    await user.click(screen.getByRole('button', { name: /Buy Account/i }));
    await user.type(screen.getByLabelText('Remark'), 'Mixed Mythic DLQ');
    await user.type(screen.getByLabelText('Purchase Amount (LKR)'), '80000');
    await user.click(screen.getByRole('radio', { name: 'Mixed' }));
    await user.click(screen.getByLabelText('Use loan from Kamal'));
    await user.type(screen.getByLabelText('Allocation from Kamal (LKR)'), '50000');
    expect(screen.getByText('LKR 30,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Dashboard shows Unsold Accounts (1), Loans & Liabilities (50,000 debt, 0 repaid)
    await waitFor(() => {
      expect(screen.getByText('Loans & Liabilities')).toBeInTheDocument();
    });

    // 3. Accounts view displays Mixed Funds badge and personal/borrowed split
    await user.click(screen.getByRole('button', { name: 'Accounts' }));
    expect(await screen.findByText('Mixed Funds')).toBeInTheDocument();
    expect(screen.getByText(/Personal LKR 30,000 · Borrowed LKR 50,000/i)).toBeInTheDocument();

    // Selling the account does NOT clear loan debt and calculates full realized profit (+20,000)
    await user.click(screen.getByRole('button', { name: /Mark as Sold/i }));
    await user.type(screen.getByLabelText('Selling Amount (LKR)'), '100000');
    expect(screen.getByText('+LKR 20,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // 4. Open Loans tab, verify partial repayment, full repayment shortcut, and safe delete block
    await user.click(screen.getByRole('button', { name: 'Loans' }));
    expect(await screen.findByText('Kamal')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/Mixed Mythic DLQ/i)).toBeInTheDocument();

    // Deleting a referenced loan is blocked safely
    await user.click(screen.getByRole('button', { name: 'Delete loan from Kamal' }));
    expect(await screen.findByText('Loan has active references')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Understood' }));

    // Record partial repayment (LKR 20,000, defaults to Other Funds since Kamal's borrowed principal is 100% allocated)
    await user.click(screen.getByRole('button', { name: /^Repay$/i }));
    expect(screen.getByText(/Other Funds selected/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Repayment Amount (LKR)'), '20000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByText('Partially Paid')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Repayments \(1\)/i }));
    expect(await screen.findByText('Other Funds')).toBeInTheDocument();

    // Complete repayment via Pay Full Balance shortcut
    await user.click(screen.getByRole('button', { name: /^Repay$/i }));
    await user.click(screen.getByRole('button', { name: 'Pay Full Balance' }));
    expect(screen.getByLabelText('Repayment Amount (LKR)')).toHaveValue('30000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByText('Paid')).toBeInTheDocument();
    });

    // 5. Verify Reports tab includes separate purchase funding, loans, debt, and net profit/cash flow (+20,000)
    await user.click(screen.getByRole('button', { name: 'Reports' }));
    expect(await screen.findByText('CODM Purchases (Personal Funds)')).toBeInTheDocument();
    expect(screen.getByText('CODM Purchases (Loan-Funded)')).toBeInTheDocument();
    expect(screen.getByText('Loans Received (Principal)')).toBeInTheDocument();
    expect(screen.getByText('Loan Principal Repayments')).toBeInTheDocument();
    expect(screen.getByText('Outstanding Debt (Period End)')).toBeInTheDocument();
  }, 15000);

  it('defaults repayments to Other Funds and supports Split repayment between Unused Loan and Other Funds in UI & Reports', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Take Loan/i }));
    await user.type(screen.getByLabelText('Lender Name'), 'Sunil');
    await user.type(screen.getByLabelText('Loan Amount (LKR)'), '20000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await user.click(await screen.findByRole('button', { name: /Repay Loan/i }));
    expect(screen.getByRole('radio', { name: 'Other Funds' })).toHaveAttribute('aria-checked', 'true');
    await user.type(screen.getByLabelText('Repayment Amount (LKR)'), '10000');
    await user.click(screen.getByRole('radio', { name: 'Split' }));
    await user.type(screen.getByLabelText('From Unused Loan Funds (LKR)'), '6000');
    expect(screen.getByText('LKR 4,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await user.click(screen.getByRole('button', { name: 'Reports' }));
    expect(await screen.findByText('Loan Principal Repayments')).toBeInTheDocument();
    expect(screen.getByText(/Unused loan LKR 6,000 · Other LKR 4,000/i)).toBeInTheDocument();
  }, 10000);

  it('supports end-to-end Account Trade-In creation, Trade History, Undo Last Trade, Selling, Transactions & Reports', async () => {
    const user = userEvent.setup();
    render(<App />);

    // 1. Buy Account A for LKR 100,000
    await user.click(await screen.findByRole('button', { name: /Buy Account/i }));
    await user.type(screen.getByLabelText('Remark'), 'Starter Mythic AK47');
    await user.type(screen.getByLabelText('Purchase Amount (LKR)'), '100000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // 2. Open Accounts, start Trade -> Receive Cash LKR 40,000 => New Carrying Cost LKR 60,000
    await user.click(screen.getByRole('button', { name: 'Accounts' }));
    expect(await screen.findByText('Starter Mythic AK47')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Trade$/i }));

    await user.type(screen.getByLabelText('Incoming Account Title'), 'Incoming Krig Mythic');
    await user.click(screen.getByRole('radio', { name: 'Receive Cash' }));
    await user.type(screen.getByLabelText('Cash Received From Buyer (LKR)'), '40000');
    expect(screen.getByText('LKR 60,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review Trade' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Trade' }));

    // Verify Trade-In & Traded badges appear
    expect(await screen.findByText('Trade-In')).toBeInTheDocument();
    expect(screen.getByText('Incoming Krig Mythic')).toBeInTheDocument();
    expect(screen.getByText('Traded')).toBeInTheDocument();

    // 3. Open Trade History, perform 2nd hop from modal, then Undo Last Trade cleanly
    await user.click(screen.getByRole('button', { name: 'View Trade History' }));
    expect(await screen.findByText('Trade Chain History')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Trade Further' }));

    await user.type(screen.getByLabelText('Incoming Account Title'), 'Temporary Second Swap');
    await user.click(screen.getByRole('button', { name: 'Review Trade' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Trade' }));
    await waitFor(() => {
      expect(screen.queryByText('Review & Confirm Trade')).not.toBeInTheDocument();
    });
    expect(await screen.findByText('Temporary Second Swap')).toBeInTheDocument();

    // Open Trade History on chain & undo latest step
    const historyButtons = screen.getAllByRole('button', { name: /Trade History/i });
    await user.click(historyButtons[0]);
    await user.click(await screen.findByRole('button', { name: 'Undo Last Trade' }));
    await user.click(await screen.findByRole('button', { name: 'Undo Trade' }));

    await waitFor(() => {
      expect(screen.queryByText('Temporary Second Swap')).not.toBeInTheDocument();
    });

    // Sell Incoming Krig Mythic from Trade History footer -> 90,000 vs 60,000 carrying cost = +30,000
    const sellButtons = screen.getAllByRole('button', { name: 'Mark as Sold' });
    await user.click(sellButtons[sellButtons.length - 1]);
    await user.type(screen.getByLabelText('Selling Amount (LKR)'), '90000');
    expect(screen.getByText('+LKR 30,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Verify Transactions ledger & Reports reflect Trade + Sale accurately
    await user.click(screen.getByRole('button', { name: 'Transactions' }));
    expect(await screen.findByText(/Starter Mythic AK47 → Incoming Krig Mythic/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reports' }));
    expect(await screen.findByText(/Account Trades \(1\)/i)).toBeInTheDocument();
    expect(screen.getAllByText('+LKR 30,000').length).toBeGreaterThanOrEqual(1);
  }, 15000);

  it('deducts purchases and expenses immediately from Available Cash, supports negative balances, and converts Other Income safely to Opening Balance', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Primary acceptance scenario: Set Opening Balance = Rs. 60,000
    await user.click(await screen.findByRole('button', { name: /Set Opening Balance/i }));
    await user.type(screen.getByLabelText('Opening Cash Amount (LKR)'), '60000');
    await user.type(screen.getByLabelText('Remark (Optional)'), 'Carried from Nov');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('LKR 60,000');
    });

    // Purchase CODM account Rs. 40,000 -> Available Cash immediately shows LKR 20,000
    await user.click(screen.getByRole('button', { name: /Buy Account/i }));
    await user.type(screen.getByLabelText('Remark'), 'Immediate Deduction AK');
    await user.type(screen.getByLabelText('Purchase Amount (LKR)'), '40000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('LKR 20,000');
    });

    // Personal Expense Rs. 25,000 -> Available Cash shows -LKR 5,000 without blocking
    await user.click(screen.getByRole('button', { name: /Add Expense/i }));
    await user.type(screen.getByLabelText('Remark'), 'Emergency expense');
    await user.type(screen.getByLabelText('Amount (LKR)'), '25000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('-LKR 5,000');
    });

    // Delete existing opening balance, record an Other Income, and convert it cleanly via UI confirmation preview
    await user.click(screen.getByRole('button', { name: /Edit Opening/i }));
    await user.click(screen.getByRole('button', { name: 'Delete opening balance' }));
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
    await user.click(deleteButtons[deleteButtons.length - 1]);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Set Opening Balance/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Add Income/i }));
    await user.type(screen.getByLabelText('Remark'), 'Nov leftover mislogged');
    await user.type(screen.getByLabelText('Amount (LKR)'), '60000');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Edit in Transactions and convert with confirmation preview
    await user.click(screen.getByRole('button', { name: 'Transactions' }));
    await user.click(await screen.findByRole('button', { name: 'Edit Nov leftover mislogged' }));
    await user.click(await screen.findByRole('button', { name: 'Convert to Opening Balance' }));
    expect(await screen.findByText(/Removes LKR 60,000 from earned Other Income/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm Conversion' }));

    // Transactions shows converted opening balance and Home immediately displays -LKR 5,000 (60k - 40k - 25k)
    expect(await screen.findByText(/Opening Balance \(Converted from Income\)/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Home' }));
    await waitFor(() => {
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('-LKR 5,000');
    });

    // Reverse conversion explicitly via Edit Opening modal -> original Income is restored cleanly
    await user.click(screen.getByRole('button', { name: /Edit Opening/i }));
    await user.click(screen.getByRole('button', { name: 'Delete opening balance' }));
    await user.click(await screen.findByRole('button', { name: /Reverse Conversion/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Set Opening Balance/i })).toBeInTheDocument();
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('-LKR 5,000');
    });

    // Scenario B: Expense of Rs. 60,000 converted to +Rs. 60,000 Opening Balance
    await user.click(screen.getByRole('button', { name: /Add Expense/i }));
    await user.type(screen.getByLabelText('Remark'), 'Mislogged starting Rs 60k');
    await user.type(screen.getByLabelText('Amount (LKR)'), '60000');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('-LKR 65,000');
    });

    await user.click(screen.getByRole('button', { name: 'Transactions' }));
    await user.click(await screen.findByRole('button', { name: 'Edit Mislogged starting Rs 60k' }));
    await user.click(await screen.findByRole('button', { name: 'Convert to Opening Balance' }));
    expect(await screen.findByText(/Removes LKR 60,000 from Personal Expenses/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm Conversion' }));
    expect(await screen.findByText(/Opening Balance \(Converted from Expense\)/i)).toBeInTheDocument();

    // Resulting cash restores +60k back + replaces old -60k expense with +60k opening = +55,000 net balance!
    await user.click(screen.getByRole('button', { name: 'Home' }));
    await waitFor(() => {
      expect(screen.getByTestId('available-cash-value')).toHaveTextContent('LKR 55,000');
    });
  }, 20000);

  it('requires explicit confirmation and shows Available Cash impact when resolving competing opening-balance conversion conflicts in Settings', async () => {
    const user = userEvent.setup();
    const expLocal = await createExpense(
      { remark: 'Local mislogged fund', amountMinor: 2_000_000, occurredAt: '2026-11-28T10:00:00Z' },
      db,
    );
    const localOb = await convertRecordToOpeningBalance(
      {
        sourceType: 'expense',
        sourceId: expLocal.id,
        amountMinor: 2_000_000,
        effectiveAt: '2026-11-28T10:00:00Z',
        remark: 'Local Expense Conversion',
      },
      db,
    );

    const competingRemoteOb = {
      id: 'remote-ob-conflict-1',
      amountMinor: 5_000_000,
      effectiveAt: '2026-11-25T10:00:00Z',
      remark: 'Remote Income Conversion',
      operationId: 'remote-op-1',
      convertedFromType: 'income' as const,
      convertedFromId: 'remote-inc-1',
      conversionReversedAt: null,
      createdAt: '2026-11-25T10:00:00Z',
      updatedAt: '2026-11-25T10:00:00Z',
      deletedAt: null,
      version: 1,
      syncStatus: 'synced' as const,
      lastSyncedAt: '2026-11-25T10:00:00Z',
      serverVersion: 1,
    };

    await db.openingBalances.put({ ...localOb, syncStatus: 'conflict' });
    await db.syncConflicts.put({
      id: `opening_balance:${localOb.id}`,
      entityType: 'opening_balance',
      entityId: localOb.id,
      localRecord: { ...localOb, syncStatus: 'conflict' },
      remoteRecord: competingRemoteOb,
      remoteSourceDeleted: false,
      detectedAt: '2026-11-29T10:00:00Z',
      reason: 'Opening balance conflict: an active opening balance already exists.',
    });

    render(<App />);
    await user.click(await screen.findByRole('button', { name: /1 Conflict/i }));

    expect(await screen.findByText(/Sync Conflicts \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Mine: Converted Expense/i)).toBeInTheDocument();
    expect(screen.getByText(/Cloud: Converted Income/i)).toBeInTheDocument();

    // Clicking Keep Mine shows explicit confirmation panel & cash impact preview instead of silently overwriting
    await user.click(screen.getByRole('button', { name: 'Keep Mine' }));
    expect(await screen.findByText(/Confirm Financial Impact \(Keep Mine\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Available Cash Effect/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore Cloud Source' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep Cloud Retired' })).toBeInTheDocument();

    // Cancel and instead inspect Keep Cloud -> shows cash effect of restoring Local Expense (-20,000) & taking Cloud (+50,000) = +30,000
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Keep Cloud' }));
    expect(await screen.findByText(/Confirm Financial Impact \(Keep Cloud\)/i)).toBeInTheDocument();
    expect(screen.getByText(/LKR 20,000 → LKR 30,000/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm & Apply' }));
    await waitFor(async () => {
      expect(await db.syncConflicts.count()).toBe(0);
      expect((await db.expenses.get(expLocal.id))?.deletedAt).toBeNull();
    });
  }, 15000);
});
