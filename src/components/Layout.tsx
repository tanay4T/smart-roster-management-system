import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  History,
  Link2,
  Moon,
  RefreshCw,
  Sliders,
  Sparkles,
  Sun,
  Users,
  WifiOff,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useSearchParams } from 'react-router-dom';
import { fetchMonthRosters, invokeEdgeFunction, resetDemoMasterData } from '../lib/api';
import { pingSupabase } from '../lib/supabase';
import { CommandPalette } from './CommandPalette';
import { GuidedTourModal } from './GuidedTour';
import { Button, ConfirmDialog, useToast } from './ui';

const NAV = [
  { to: '/roster', label: 'Roster', icon: CalendarDays },
  { to: '/team', label: 'Team', icon: Users },
  { to: '/brands', label: 'Brands & Processes', icon: Building2 },
  { to: '/assignments', label: 'Assignments', icon: Link2 },
  { to: '/rules', label: 'Rules', icon: Sliders },
  { to: '/history', label: 'History', icon: History },
];

export function useMonthParam() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('month');
  const month = raw && /^\d{4}-\d{2}$/.test(raw) ? raw : '2027-01';
  const setMonth = (next: string) => {
    const p = new URLSearchParams(params);
    p.set('month', next);
    setParams(p);
  };
  return [month, setMonth] as const;
}

export function Layout() {
  const [month, setMonth] = useMonthParam();
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('sr-theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('sr-theme', dark ? 'dark' : 'light');
  }, [dark]);
  const qc = useQueryClient();
  const { toast } = useToast();

  const health = useQuery({
    queryKey: ['supabase-health'],
    queryFn: pingSupabase,
    refetchInterval: 60_000,
    retry: false,
  });

  const monthRosters = useQuery({
    queryKey: ['month-rosters', month],
    queryFn: () => fetchMonthRosters(month),
  });

  const activeDraft = (monthRosters.data ?? []).find(r => r.status === 'DRAFT');
  const activePublished = (monthRosters.data ?? []).find(r => r.status === 'PUBLISHED');

  async function handleResetDemo() {
    setResetting(true);
    try {
      const res = await resetDemoMasterData();
      await qc.invalidateQueries();
      toast(
        res.mode === 'edge'
          ? 'Demo data and rosters reset to initial seed.'
          : 'Demo master data reset to initial seed (rosters unchanged until Edge Function reset-demo is deployed).',
        'success',
      );
      setResetOpen(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Reset failed', 'error');
    } finally {
      setResetting(false);
    }
  }

  async function handleStaleAction(mode: 'validate' | 'generate') {
    if (!activeDraft) return;
    setRevalidating(true);
    try {
      const res =
        mode === 'validate'
          ? await invokeEdgeFunction('validate', { rosterId: activeDraft.id })
          : await invokeEdgeFunction('generate', { month });
      if (!res.ok) {
        toast(res.error?.message || `Edge function '${mode}' returned an error (deploy Phase 3 Edge Functions to invoke from browser).`, 'error');
      } else {
        await qc.invalidateQueries({ queryKey: ['month-rosters', month] });
        toast(mode === 'validate' ? 'Re-validation finished.' : `Regenerated draft for ${month}.`);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not reach Edge Function yet.', 'error');
    } finally {
      setRevalidating(false);
    }
  }

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 border-r border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <div className="text-sm font-bold tracking-tight text-slate-900">Smart Roster</div>
          <div className="text-xs text-slate-500">D2C Operations Scheduler</div>
        </div>
        <nav className="space-y-1 p-3">
          {NAV.map(item => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={`${item.to}?month=${month}`}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                    isActive ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </NavLink>
            );
          })}
        </nav>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Connection Health Banner */}
        {health.data && !health.data.ok && (
          <div className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-6 py-2.5 text-sm text-red-900">
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>
                <strong>Database unreachable:</strong> {health.data.error || 'Supabase project may be paused or offline.'}
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => health.refetch()}>
              Retry Connection
            </Button>
          </div>
        )}

        {/* Always-Visible Demo Banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-6 py-2 text-xs text-indigo-950 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200">
          <div>
            <strong>Demo Data:</strong> Try <em>Add Leave → Scenario A</em> (Aditya Rao on Jan 12) or press <kbd className="rounded bg-white/80 px-1 font-mono text-[10px] dark:bg-slate-800">⌘K</kbd> to jump around.
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setTourOpen(true)}>
              <Sparkles className="h-3 w-3 text-indigo-600" /> 60-sec Tour
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setResetOpen(true)}>
              <RefreshCw className="h-3 w-3" /> Reset Demo Data
            </Button>
          </div>
        </div>

        {/* Stale Roster Banner */}
        {activeDraft?.staleSince && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>Draft roster for {month} is out of date:</strong> Master data changed since {new Date(activeDraft.staleSince).toLocaleString()}. Existing rosters are never overwritten automatically.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" disabled={revalidating} onClick={() => handleStaleAction('validate')}>
                Re-validate
              </Button>
              <Button size="sm" variant="primary" disabled={revalidating} onClick={() => handleStaleAction('generate')}>
                Regenerate Draft
              </Button>
            </div>
          </div>
        )}

        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
            <span>Active Month:</span>
            <input
              type="month"
              value={month}
              onChange={e => e.target.value && setMonth(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            {activePublished ? (
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                Published (v{activePublished.latestVersion})
              </span>
            ) : activeDraft ? (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                Draft (v{activeDraft.latestVersion} · {activeDraft.errorCount} errors)
              </span>
            ) : (
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                No roster generated
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <CommandPalette month={month} />
            <button
              type="button"
              onClick={() => setDark(v => !v)}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
              title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* Page Body */}
        <main className="flex-1 p-6 animate-page-in">
          <Outlet />
        </main>
      </div>

      <GuidedTourModal open={tourOpen} onClose={() => setTourOpen(false)} />

      <ConfirmDialog
        open={resetOpen}
        title="Reset Demo Data?"
        description="This restores the 33 sample employees, 5 pods, 25 brands, 41 processes, default rules, holidays, and leaves."
        confirmLabel="Reset Demo Data"
        danger={false}
        busy={resetting}
        onConfirm={handleResetDemo}
        onCancel={() => setResetOpen(false)}
      />
    </div>
  );
}
