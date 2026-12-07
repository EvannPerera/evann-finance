import { BottomNav } from './components/BottomNav';
import { Header } from './components/Header';
import { PwaUpdateBanner } from './components/PwaUpdateBanner';
import { OpeningBalanceModal } from './components/modals/OpeningBalanceModal';
import { QuickForms } from './components/modals/QuickForms';
import { SettingsModal } from './components/modals/SettingsModal';
import { TradeAccountModal } from './components/modals/TradeAccountModal';
import { TradeHistoryModal } from './components/modals/TradeHistoryModal';
import { FinanceProvider, useFinance } from './context/FinanceContext';
import { AccountsView } from './views/AccountsView';
import { HomeView } from './views/HomeView';
import { LoansView } from './views/LoansView';
import { ReportsView } from './views/ReportsView';
import { TransactionsView } from './views/TransactionsView';

function AppShell() {
  const { activeTab } = useFinance();

  return (
    <div className="min-h-dvh w-full bg-[var(--bg-app)] text-[var(--text-primary)]">
      <Header />
      <main className="safe-main mx-auto w-full max-w-2xl pt-4">
        {activeTab === 'home' && <HomeView />}
        {activeTab === 'accounts' && <AccountsView />}
        {activeTab === 'loans' && <LoansView />}
        {activeTab === 'transactions' && <TransactionsView />}
        {activeTab === 'reports' && <ReportsView />}
      </main>
      <BottomNav />
      <OpeningBalanceModal />
      <QuickForms />
      <TradeAccountModal />
      <TradeHistoryModal />
      <SettingsModal />
      <PwaUpdateBanner />
    </div>
  );
}

export function App() {
  return (
    <FinanceProvider>
      <AppShell />
    </FinanceProvider>
  );
}

export default App;
