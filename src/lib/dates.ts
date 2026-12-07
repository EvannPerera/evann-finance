export interface LocalYearMonth {
  year: number;
  month: number; // 1-12
}

/**
 * Returns the device's current local year and month (1-12).
 */
export function getCurrentLocalYearMonth(now: Date = new Date()): LocalYearMonth {
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
  };
}

/**
 * Extracts local calendar year and month (1-12) from a timestamp string or Date
 * WITHOUT shifting through UTC conversion.
 */
export function getLocalYearMonth(timestamp: string | Date): LocalYearMonth {
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
  };
}

/**
 * Returns true if the timestamp falls within the given local calendar month (1-12).
 */
export function isInLocalMonth(
  timestamp: string,
  year: number,
  month: number,
): boolean {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return false;
  return d.getFullYear() === year && d.getMonth() + 1 === month;
}

/**
 * Returns true if the timestamp falls within the given local calendar year.
 */
export function isInLocalYear(timestamp: string, year: number): boolean {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return false;
  return d.getFullYear() === year;
}

/**
 * Returns the inclusive start timestamp (ms) of the given local month.
 */
export function getLocalMonthStartMs(year: number, month: number): number {
  return new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
}

/**
 * Returns the inclusive end timestamp (ms) of the given local month.
 */
export function getLocalMonthEndMs(year: number, month: number): number {
  return new Date(year, month, 0, 23, 59, 59, 999).getTime();
}

/**
 * Returns the inclusive start timestamp (ms) of the given local year.
 */
export function getLocalYearStartMs(year: number): number {
  return new Date(year, 0, 1, 0, 0, 0, 0).getTime();
}

/**
 * Returns the inclusive end timestamp (ms) of the given local year.
 */
export function getLocalYearEndMs(year: number): number {
  return new Date(year, 11, 31, 23, 59, 59, 999).getTime();
}

/**
 * Computes previous calendar month, properly rolling over year boundaries.
 */
export function getPreviousMonth(year: number, month: number): LocalYearMonth {
  if (month <= 1) {
    return { year: year - 1, month: 12 };
  }
  return { year, month: month - 1 };
}

/**
 * Computes next calendar month, properly rolling over year boundaries.
 */
export function getNextMonth(year: number, month: number): LocalYearMonth {
  if (month >= 12) {
    return { year: year + 1, month: 1 };
  }
  return { year, month: month + 1 };
}

/**
 * Formats an ISO timestamp for an HTML `<input type="datetime-local">` using local wall-clock time.
 */
export function toLocalDateTimeInputValue(timestamp: string | Date): string {
  const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(d.getTime())) {
    return toLocalDateTimeInputValue(new Date());
  }
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/**
 * Parses an HTML `<input type="datetime-local">` string as local wall-clock time
 * and returns a valid ISO-8601 timestamp representing that exact local instant.
 */
export function fromLocalDateTimeInputValue(inputValue: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    inputValue.trim(),
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  const localDate = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    Number.isNaN(localDate.getTime()) ||
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== day
  ) {
    return null;
  }

  return localDate.toISOString();
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatMonthYear(year: number, month: number): string {
  const name = MONTH_NAMES[month - 1] ?? '';
  return `${name} ${year}`;
}

export function formatShortMonth(month: number): string {
  return SHORT_MONTH_NAMES[month - 1] ?? '';
}

export function formatLocalDateTime(timestamp: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return 'Invalid date';
  return new Intl.DateTimeFormat('en-LK', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

export function formatLocalDateFull(timestamp: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return 'Invalid date';
  return new Intl.DateTimeFormat('en-LK', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}
