import { Link } from 'react-router-dom';
import { Button, Card } from '../components/ui';
import { useMonthParam } from '../components/Layout';

export function RosterPlaceholderPage() {
  const [month] = useMonthParam();
  return (
    <Card className="p-8 text-center">
      <h1 className="text-xl font-semibold text-slate-900">Monthly Roster ({month})</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
        Interactive roster generation, 5 views (Company, Pod, Brand, Process, Employee), conflict panel, and What-If simulator will live here in Phase 5 & Phase 6.
      </p>
      <div className="mt-5 flex justify-center gap-2">
        <Link to={`/team?month=${month}`}>
          <Button variant="secondary">Manage Team</Button>
        </Link>
        <Link to={`/assignments?month=${month}`}>
          <Button variant="secondary">Manage Assignments</Button>
        </Link>
        <Link to={`/rules?month=${month}`}>
          <Button>Configure Rules</Button>
        </Link>
      </div>
    </Card>
  );
}

export function HistoryPlaceholderPage() {
  const [month] = useMonthParam();
  return (
    <Card className="p-8 text-center">
      <h1 className="text-xl font-semibold text-slate-900">Version History & Audit Log ({month})</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
        Version snapshots, side-by-side diffs, and audit log viewer will be wired in Phase 5 & Phase 6.
      </p>
    </Card>
  );
}

export function NotFoundPage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center text-center">
      <div className="text-4xl font-bold text-slate-300">404</div>
      <h1 className="mt-2 text-lg font-semibold text-slate-900">Page not found</h1>
      <p className="mt-1 text-sm text-slate-500">The URL you entered does not match any screen.</p>
      <Link to="/team" className="mt-4">
        <Button>Go to Team</Button>
      </Link>
    </div>
  );
}
