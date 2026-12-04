import { BottomNav } from './components/BottomNav';
import { Header } from './components/Header';
import { PwaUpdateBanner } from './components/PwaUpdateBanner';
import { QuickForms } from './components/modals/QuickForms';
import { SettingsModal } from './components/modals/SettingsModal';
import { FinanceProvider, useFinance } from './context/FinanceContext';
import { AccountsView } from './views/AccountsView';
import { HomeView } from './views/HomeView';
import { ReportsView } from './views/ReportsView';
import { TransactionsView } from './views/TransactionsView';

function AppShell() {
  const { activeTab } = useFinance();

  return (
    <div className="min-h-dvh bg-[var(--bg-app)] text-[var(--text-primary)]">
      <Header />
      <main className="pb-nav-safe mx-auto max-w-2xl px-4 pt-4">
        {activeTab === 'home' && <HomeView />}
        {activeTab === 'accounts' && <AccountsView />}
        {activeTab === 'transactions' && <TransactionsView />}
        {activeTab === 'reports' && <ReportsView />}
      </main>
      <BottomNav />
      <QuickForms />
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
