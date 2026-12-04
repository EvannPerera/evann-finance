import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { Header } from '../components/Header';
import { FinanceProvider } from '../context/FinanceContext';

describe('iOS responsiveness, header clarity, and VisualViewport modal handling', () => {
  const originalVisualViewport = window.visualViewport;
  const originalInnerHeight = window.innerHeight;
  const originalInnerWidth = window.innerWidth;

  afterEach(() => {
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: originalVisualViewport,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: originalInnerHeight,
    });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalInnerWidth,
    });
    document.documentElement.style.overflow = '';
    document.body.style.overflow = '';
  });

  it('renders a sharp opaque header without backdrop-blur compositing', () => {
    render(
      <FinanceProvider>
        <Header />
      </FinanceProvider>,
    );
    const header = screen.getByRole('banner');
    expect(header.className).not.toMatch(/backdrop-blur/);
    expect(header.className).toContain('bg-slate-50');
    expect(header.className).toContain('dark:bg-[#090d16]');
  });

  it('resizes modal to VisualViewport on keyboard open, keeps Save accessible, preserves unsaved form values, locks body scroll, and cleans up listeners', async () => {
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const vvMock = {
      width: 430,
      height: 932,
      offsetTop: 0,
      offsetLeft: 0,
      addEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(cb);
      }),
    };

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 932 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: vvMock,
    });

    const user = userEvent.setup();
    render(<App />);

    // Open Buy Account modal
    await user.click(await screen.findByRole('button', { name: /Buy Account/i }));
    const dialog = await screen.findByRole('dialog');

    // Background scroll is locked
    expect(document.body.style.overflow).toBe('hidden');
    expect(dialog.getAttribute('data-keyboard-open')).toBe('false');

    // Type unsaved form values
    const remarkInput = screen.getByLabelText('Remark') as HTMLInputElement;
    const amountInput = screen.getByLabelText('Purchase Amount (LKR)') as HTMLInputElement;
    await user.type(remarkInput, 'Mythic Krig Draft');
    await user.type(amountInput, '15000');

    // Simulate iPhone keyboard opening (VisualViewport shrinks from 932 -> 560, offsetTop: 24)
    await act(async () => {
      vvMock.height = 560;
      vvMock.offsetTop = 24;
      for (const cb of listeners.get('resize') ?? []) {
        if (typeof cb === 'function') cb(new Event('resize'));
      }
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(dialog.getAttribute('data-keyboard-open')).toBe('true');
    expect(dialog.style.height).toBe('560px');
    expect(dialog.style.top).toBe('24px');

    // Unsaved values remain intact and Save button remains accessible
    expect(remarkInput.value).toBe('Mythic Krig Draft');
    expect(amountInput.value).toBe('15000');
    expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();

    // Simulate keyboard dismissal
    await act(async () => {
      vvMock.height = 932;
      vvMock.offsetTop = 0;
      for (const cb of listeners.get('resize') ?? []) {
        if (typeof cb === 'function') cb(new Event('resize'));
      }
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(dialog.getAttribute('data-keyboard-open')).toBe('false');
    expect(dialog.style.height).toBe('932px');
    expect(remarkInput.value).toBe('Mythic Krig Draft');

    // Close modal -> restores background overflow & cleans up VisualViewport listeners
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.body.style.overflow).toBe('');
    expect(vvMock.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(vvMock.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
  });
});
