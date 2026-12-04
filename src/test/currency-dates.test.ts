import { describe, expect, it } from 'vitest';
import {
  formatCurrency,
  minorToInputValue,
  parseCurrencyInput,
} from '../lib/currency';
import {
  fromLocalDateTimeInputValue,
  getLocalMonthEndMs,
  getLocalYearMonth,
  getNextMonth,
  getPreviousMonth,
  isInLocalMonth,
  toLocalDateTimeInputValue,
} from '../lib/dates';

describe('currency minor-unit handling', () => {
  it('parses valid positive amounts without floating point drift', () => {
    expect(parseCurrencyInput('0.10')).toEqual({ ok: true, valueMinor: 10 });
    expect(parseCurrencyInput('0.20')).toEqual({ ok: true, valueMinor: 20 });
    expect(parseCurrencyInput('1,500.50')).toEqual({ ok: true, valueMinor: 150050 });
    expect(parseCurrencyInput('25000')).toEqual({ ok: true, valueMinor: 2500000 });
    expect(parseCurrencyInput('19.99')).toEqual({ ok: true, valueMinor: 1999 });
  });

  it('rejects negative, zero, empty, and malformed amounts', () => {
    expect(parseCurrencyInput('')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('   ')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('0')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('0.00')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('-500')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('-0.01')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('12.345')).toMatchObject({ ok: false });
    expect(parseCurrencyInput('12abc')).toMatchObject({ ok: false });
  });

  it('formats LKR currency and signed values properly', () => {
    expect(formatCurrency(150000)).toBe('LKR 1,500');
    expect(formatCurrency(150050)).toBe('LKR 1,500.50');
    expect(formatCurrency(-250000, { showSign: true })).toBe('-LKR 2,500');
    expect(formatCurrency(250000, { showSign: true })).toBe('+LKR 2,500');
    expect(minorToInputValue(150050)).toBe('1500.50');
    expect(minorToInputValue(150000)).toBe('1500');
  });
});

describe('local calendar date handling', () => {
  it('groups timestamps by device-local month without UTC shift', () => {
    // Construct a local Date at 00:15 AM on the 1st of December local time
    const localDecFirstMidnight = new Date(2026, 11, 1, 0, 15, 0, 0);
    const iso = localDecFirstMidnight.toISOString();

    expect(getLocalYearMonth(iso)).toEqual({ year: 2026, month: 12 });
    expect(isInLocalMonth(iso, 2026, 12)).toBe(true);
    expect(isInLocalMonth(iso, 2026, 11)).toBe(false);
  });

  it('round-trips datetime-local strings using local wall-clock time', () => {
    const localInput = '2026-01-01T00:30';
    const iso = fromLocalDateTimeInputValue(localInput);
    expect(iso).not.toBeNull();
    expect(toLocalDateTimeInputValue(iso!)).toBe(localInput);
    expect(getLocalYearMonth(iso!)).toEqual({ year: 2026, month: 1 });
  });

  it('handles year boundaries for previous/next month and month end', () => {
    expect(getPreviousMonth(2026, 1)).toEqual({ year: 2025, month: 12 });
    expect(getNextMonth(2025, 12)).toEqual({ year: 2026, month: 1 });

    const febLeapEnd = new Date(getLocalMonthEndMs(2024, 2));
    expect(febLeapEnd.getFullYear()).toBe(2024);
    expect(febLeapEnd.getMonth()).toBe(1);
    expect(febLeapEnd.getDate()).toBe(29);
  });
});
