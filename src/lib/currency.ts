const MAX_SAFE_AMOUNT_MINOR = 9_000_000_000_000; // 90 billion LKR in minor units

export type ParseCurrencyResult =
  | { ok: true; valueMinor: number }
  | { ok: false; error: string };

/**
 * Parses a user-entered currency string (e.g. "1500", "1,500.50") into integer minor units (cents).
 * Rejects empty strings, negative numbers, zero, non-numeric characters, and >2 decimal places.
 */
export function parseCurrencyInput(
  raw: string,
  options?: { allowZero?: boolean },
): ParseCurrencyResult {
  const cleaned = raw.trim().replace(/,/g, '').replace(/\s+/g, '');

  if (!cleaned) {
    return { ok: false, error: 'Amount is required.' };
  }

  if (cleaned.startsWith('-')) {
    return { ok: false, error: 'Amount cannot be negative.' };
  }

  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { ok: false, error: 'Enter a valid positive amount.' };
  }

  const [wholePart, fracPart = ''] = cleaned.split('.');
  if (fracPart.length > 2) {
    return { ok: false, error: 'Maximum 2 decimal places allowed.' };
  }

  const paddedFrac = fracPart.padEnd(2, '0');
  const wholeNum = Number(wholePart);
  const fracNum = Number(paddedFrac);

  if (!Number.isFinite(wholeNum) || !Number.isFinite(fracNum)) {
    return { ok: false, error: 'Amount is out of range.' };
  }

  const valueMinor = wholeNum * 100 + fracNum;

  if (!Number.isSafeInteger(valueMinor) || valueMinor > MAX_SAFE_AMOUNT_MINOR) {
    return { ok: false, error: 'Amount exceeds supported limit.' };
  }

  if (valueMinor < 0 || (!options?.allowZero && valueMinor === 0)) {
    return { ok: false, error: 'Amount must be greater than zero.' };
  }

  return { ok: true, valueMinor };
}

export interface FormatCurrencyOptions {
  showSign?: boolean;
  alwaysShowDecimals?: boolean;
  compact?: boolean;
}

/**
 * Formats integer minor units as LKR (default currency).
 */
export function formatCurrency(
  amountMinor: number,
  options: FormatCurrencyOptions = {},
): string {
  const { showSign = false, alwaysShowDecimals = false, compact = false } = options;
  const safeMinor = Number.isFinite(amountMinor) ? Math.round(amountMinor) : 0;
  const isNegative = safeMinor < 0;
  const absMinor = Math.abs(safeMinor);
  const major = absMinor / 100;
  const hasCents = absMinor % 100 !== 0;

  let formattedNumber: string;
  if (compact && major >= 100_000) {
    formattedNumber = new Intl.NumberFormat('en-LK', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(major);
  } else {
    formattedNumber = new Intl.NumberFormat('en-LK', {
      minimumFractionDigits: alwaysShowDecimals || hasCents ? 2 : 0,
      maximumFractionDigits: alwaysShowDecimals || hasCents ? 2 : 0,
    }).format(major);
  }

  const signPrefix = isNegative ? '-' : showSign && safeMinor > 0 ? '+' : '';
  return `${signPrefix}LKR ${formattedNumber}`;
}

/**
 * Converts integer minor units into a plain editable string for input fields.
 */
export function minorToInputValue(amountMinor: number): string {
  const safeMinor = Math.max(0, Math.round(amountMinor));
  const whole = Math.floor(safeMinor / 100);
  const cents = safeMinor % 100;
  if (cents === 0) {
    return String(whole);
  }
  return `${whole}.${String(cents).padStart(2, '0')}`;
}
