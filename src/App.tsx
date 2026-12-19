import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/ui';
import { AssignmentsPage } from './pages/AssignmentsPage';
import { BrandsPage } from './pages/BrandsPage';
import { HistoryPage } from './pages/HistoryPage';
import { NotFoundPage } from './pages/Placeholders';
import { RosterPage } from './pages/RosterPage';
import { RulesPage } from './pages/RulesPage';
import { TeamPage } from './pages/TeamPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 20_000, retry: 1 },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/" element={<Navigate to="/roster?month=2027-01" replace />} />
              <Route path="/roster" element={<RosterPage />} />
              <Route path="/team" element={<TeamPage />} />
              <Route path="/brands" element={<BrandsPage />} />
              <Route path="/assignments" element={<AssignmentsPage />} />
              <Route path="/rules" element={<RulesPage />} />
              <Route path="/history" element={<HistoryPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}

export default App;
