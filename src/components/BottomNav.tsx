import { BarChart3, Gamepad2, Home, Landmark, ReceiptText } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import type { NavTab } from '../types/finance';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'accounts', label: 'Accounts', icon: Gamepad2 },
  { id: 'loans', label: 'Loans', icon: Landmark },
  { id: 'transactions', label: 'Transactions', icon: ReceiptText },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
];

export function BottomNav() {
  const { activeTab, setActiveTab } = useFinance();

  return (
    <nav
      aria-label="Primary Navigation"
      className="safe-bottom-nav fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0d1320]"
    >
      <div className="mx-auto grid w-full max-w-2xl grid-cols-5 px-1.5 pt-1.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-[52px] min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 text-[10px] font-medium transition active:scale-95 sm:px-1 sm:text-[11px] ${
                active
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="h-5 w-5 shrink-0" />
              <span className="max-w-full truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
