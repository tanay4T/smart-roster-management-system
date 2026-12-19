import { Command, Keyboard, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Input } from './ui';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  action: () => void;
}

export function CommandPalette({ month }: { month: string }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    function onKey(ev: KeyboardEvent) {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setOpen(v => !v);
        setQuery('');
      } else if (ev.key === '?' && !(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLSelectElement)) {
        ev.preventDefault();
        setShortcutsOpen(v => !v);
      } else if (ev.key === 'Escape') {
        setOpen(false);
        setShortcutsOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const items = useMemo<PaletteItem[]>(
    () => [
      { id: 'r-co', group: 'Roster Views', label: 'Company-wide Roster Grid', action: () => navigate(`/roster?month=${month}&view=company`) },
      { id: 'r-pod', group: 'Roster Views', label: 'Pod-wise View', action: () => navigate(`/roster?month=${month}&view=pod`) },
      { id: 'r-br', group: 'Roster Views', label: 'Brand-wise View', action: () => navigate(`/roster?month=${month}&view=brand`) },
      { id: 'r-pr', group: 'Roster Views', label: 'Process-wise View', action: () => navigate(`/roster?month=${month}&view=process`) },
      { id: 'r-emp', group: 'Roster Views', label: 'Employee Calendar View', action: () => navigate(`/roster?month=${month}&view=employee`) },
      { id: 'r-fair', group: 'Roster Views', label: 'Fairness Comparison Table', action: () => navigate(`/roster?month=${month}&view=fairness`) },
      { id: 'r-gaps', group: 'Quick Filters', label: 'Show Coverage Gaps Only', action: () => navigate(`/roster?month=${month}&gapsOnly=1`) },
      { id: 'nav-team', group: 'Navigate', label: 'Team & Pods CRUD', action: () => navigate(`/team?month=${month}`) },
      { id: 'nav-brands', group: 'Navigate', label: 'Brands & Processes CRUD', action: () => navigate(`/brands?month=${month}`) },
      { id: 'nav-assign', group: 'Navigate', label: 'Assignments Matrix', action: () => navigate(`/assignments?month=${month}`) },
      { id: 'nav-rules', group: 'Navigate', label: 'Rules, Demand Preview & Holidays', action: () => navigate(`/rules?month=${month}`) },
      { id: 'nav-hist', group: 'Navigate', label: 'Version History & Audit Log', action: () => navigate(`/history?month=${month}`) },
    ],
    [month, navigate],
  );

  const filtered = items.filter(i => !query || i.label.toLowerCase().includes(query.toLowerCase()) || i.group.toLowerCase().includes(query.toLowerCase()));

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-500 hover:border-slate-400 hover:text-slate-800 cursor-pointer dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
        title="Open command palette (Ctrl+K / ⌘K)"
      >
        <Search className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Quick jump</span>
        <kbd className="rounded bg-slate-100 px-1 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          <Command className="inline h-2.5 w-2.5" />K
        </kbd>
      </button>

      <button
        type="button"
        onClick={() => setShortcutsOpen(true)}
        className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer dark:text-slate-400 dark:hover:bg-slate-800"
        title="Keyboard shortcuts (?)"
      >
        <Keyboard className="h-4 w-4" />
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 pt-24 p-4" onClick={() => setOpen(false)}>
          <div
            className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 animate-page-in"
            onClick={e => e.stopPropagation()}
          >
            <div className="border-b border-slate-200 p-3 dark:border-slate-800">
              <Input
                autoFocus
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Jump to view, screen, or filter..."
              />
            </div>
            <div className="max-h-72 overflow-y-auto p-2">
              {filtered.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">No matching commands.</div>
              ) : (
                filtered.map(item => (
                  <button
                    key={item.id}
                    onClick={() => {
                      item.action();
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm text-slate-800 hover:bg-indigo-50 hover:text-indigo-900 cursor-pointer dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <span>{item.label}</span>
                    <span className="text-[11px] text-slate-400">{item.group}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {shortcutsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setShortcutsOpen(false)}>
          <div
            className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Keyboard Shortcuts</h3>
              <button onClick={() => setShortcutsOpen(false)} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex justify-between"><span>Quick Jump Palette</span><kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">Ctrl+K / ⌘K</kbd></div>
              <div className="flex justify-between"><span>Move Between Grid Cells</span><kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">↑ ↓ ← →</kbd></div>
              <div className="flex justify-between"><span>Show This Help</span><kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">?</kbd></div>
              <div className="flex justify-between"><span>Close Dialogs</span><kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">Esc</kbd></div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
