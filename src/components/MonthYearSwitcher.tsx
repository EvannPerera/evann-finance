import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import {
  formatMonthYear,
  getCurrentLocalYearMonth,
  getNextMonth,
  getPreviousMonth,
} from '../lib/dates';

interface MonthYearSwitcherProps {
  mode?: 'month' | 'year';
}

export function MonthYearSwitcher({ mode = 'month' }: MonthYearSwitcherProps) {
  const { selectedYear, selectedMonth, setSelectedPeriod, jumpToCurrentMonth } = useFinance();
  const current = getCurrentLocalYearMonth();

  const isCurrentPeriod =
    mode === 'year'
      ? selectedYear === current.year
      : selectedYear === current.year && selectedMonth === current.month;

  const handlePrev = () => {
    if (mode === 'year') {
      setSelectedPeriod(selectedYear - 1, selectedMonth);
    } else {
      const prev = getPreviousMonth(selectedYear, selectedMonth);
      setSelectedPeriod(prev.year, prev.month);
    }
  };

  const handleNext = () => {
    if (mode === 'year') {
      setSelectedPeriod(selectedYear + 1, selectedMonth);
    } else {
      const next = getNextMonth(selectedYear, selectedMonth);
      setSelectedPeriod(next.year, next.month);
    }
  };

  const currentYear = current.year;
  const yearOptions: number[] = [];
  for (let y = currentYear - 5; y <= currentYear + 1; y += 1) {
    yearOptions.push(y);
  }
  if (!yearOptions.includes(selectedYear)) {
    yearOptions.push(selectedYear);
    yearOptions.sort((a, b) => a - b);
  }

  return (
    <div className="flex w-full items-center justify-between gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xs dark:border-slate-800 dark:bg-[#111827]">
      <button
        type="button"
        onClick={handlePrev}
        aria-label={mode === 'year' ? 'Previous year' : 'Previous month'}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-600 transition hover:bg-slate-100 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <ChevronLeft className="h-5 w-5" />
      </button>

      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-1">
        {mode === 'month' ? (
          <div className="flex min-w-0 items-center gap-1">
            <select
              aria-label="Select month"
              value={selectedMonth}
              onChange={(e) => setSelectedPeriod(selectedYear, Number(e.target.value))}
              className="min-h-[40px] max-w-full rounded-xl bg-transparent px-1.5 text-base font-semibold text-slate-900 focus:outline-none dark:text-slate-100"
            >
              {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                <option key={m} value={m} className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
                  {formatMonthYear(selectedYear, m).split(' ')[0]}
                </option>
              ))}
            </select>
            <select
              aria-label="Select year"
              value={selectedYear}
              onChange={(e) => setSelectedPeriod(Number(e.target.value), selectedMonth)}
              className="min-h-[40px] rounded-xl bg-transparent px-1 text-base font-semibold text-slate-900 focus:outline-none dark:text-slate-100"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y} className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
                  {y}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <select
            aria-label="Select year"
            value={selectedYear}
            onChange={(e) => setSelectedPeriod(Number(e.target.value), selectedMonth)}
            className="min-h-[40px] rounded-xl bg-transparent px-3 text-base font-semibold text-slate-900 focus:outline-none dark:text-slate-100"
          >
            {yearOptions.map((y) => (
              <option key={y} value={y} className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
                {y}
              </option>
            ))}
          </select>
        )}

        {!isCurrentPeriod && (
          <button
            type="button"
            onClick={jumpToCurrentMonth}
            className="shrink-0 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 transition hover:bg-emerald-500/25 dark:text-emerald-400"
          >
            Current
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={handleNext}
        aria-label={mode === 'year' ? 'Next year' : 'Next month'}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-600 transition hover:bg-slate-100 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <ChevronRight className="h-5 w-5" />
      </button>
    </div>
  );
}
