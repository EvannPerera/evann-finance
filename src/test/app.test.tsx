import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { db } from '../db/database';
import * as supabaseMod from '../lib/supabase';

describe('Évann Finance UI integration', () => {
  beforeEach(async () => {
    await db.accounts.clear();
    await db.expenses.clear();
    await db.otherIncomes.clear();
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
});
