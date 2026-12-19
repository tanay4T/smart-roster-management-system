import { FlaskConical, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Ctx, type CalendarType, type RosterChange } from '../engine';
import { runWhatIfSimulation, type WhatIfSimResult } from '../lib/operations-api';
import type { RosterSnapshotData } from '../lib/roster-api';
import { Badge, Button, Card, Input, Select } from './ui';

type ScenarioItem =
  | { id: string; kind: 'LEAVE'; label: string; employeeId: string; date: string }
  | { id: string; kind: 'SUNDAY_365'; label: string; processId: string }
  | { id: string; kind: 'MIN_STAFF'; label: string; processId: string; minStaff: number }
  | { id: string; kind: 'REMOVE_EMP'; label: string; employeeId: string };

export function WhatIfPanel({
  snapshot,
  result,
  onResult,
  onDiscard,
  onApplyForReal,
}: {
  snapshot: RosterSnapshotData;
  result: WhatIfSimResult | null;
  onResult: (res: WhatIfSimResult | null) => void;
  onDiscard: () => void;
  onApplyForReal: (changes: RosterChange[]) => Promise<void>;
}) {
  const c = useMemo(() => new Ctx(snapshot.dataset), [snapshot.dataset]);
  const [items, setItems] = useState<ScenarioItem[]>([]);
  const [kind, setKind] = useState<ScenarioItem['kind']>('SUNDAY_365');
  const [empId, setEmpId] = useState(c.activeEmployees[0]?.id ?? '');
  const [procId, setProcId] = useState(c.activeProcesses.find(p => p.calendar !== 'ALL_365')?.id ?? c.activeProcesses[0]?.id ?? '');
  const [date, setDate] = useState(`${snapshot.month}-12`);
  const [minStaff, setMinStaff] = useState(2);
  const [regenerate, setRegenerate] = useState(false);
  const [running, setRunning] = useState(false);

  async function recompute(nextItems: ScenarioItem[], nextRegen: boolean) {
    if (!nextItems.length) {
      onResult(null);
      return;
    }
    setRunning(true);
    try {
      const changes: RosterChange[] = nextItems
        .filter((x): x is Extract<ScenarioItem, { kind: 'LEAVE' }> => x.kind === 'LEAVE')
        .map(x => ({
          id: x.id,
          type: 'LEAVE',
          leave: { employeeId: x.employeeId, date: x.date, type: 'PLANNED' },
          reason: x.label,
        }));
      const brandUpdates = nextItems
        .filter(x => x.kind === 'SUNDAY_365' || x.kind === 'MIN_STAFF')
        .map(x =>
          x.kind === 'SUNDAY_365'
            ? { processId: x.processId, calendar: 'ALL_365' as CalendarType }
            : { processId: x.processId, minStaff: x.minStaff },
        );
      const removeEmployeeIds = nextItems
        .filter((x): x is Extract<ScenarioItem, { kind: 'REMOVE_EMP' }> => x.kind === 'REMOVE_EMP')
        .map(x => x.employeeId);

      const res = await runWhatIfSimulation(snapshot, {
        changes,
        brandUpdates,
        employeeUpdates: removeEmployeeIds.length ? { removeEmployeeIds } : undefined,
        regenerate: nextRegen,
      });
      onResult(res);
    } finally {
      setRunning(false);
    }
  }

  function addItem() {
    const id = `sim-${Date.now()}`;
    let item: ScenarioItem;
    if (kind === 'LEAVE') {
      item = { id, kind, employeeId: empId, date, label: `Emergency leave: ${c.name(empId)} on ${date}` };
    } else if (kind === 'SUNDAY_365') {
      const p = c.procById.get(procId)!;
      item = { id, kind, processId: procId, label: `Start 365-day ops: ${c.label(p)}` };
    } else if (kind === 'MIN_STAFF') {
      const p = c.procById.get(procId)!;
      item = { id, kind, processId: procId, minStaff, label: `Raise min staff to ${minStaff}: ${c.label(p)}` };
    } else {
      item = { id, kind, employeeId: empId, label: `Remove/resign: ${c.name(empId)}` };
    }
    const next = [...items, item];
    setItems(next);
    void recompute(next, regenerate);
  }

  function removeItem(id: string) {
    const next = items.filter(x => x.id !== id);
    setItems(next);
    void recompute(next, regenerate);
  }

  const pureChangesOnly = items.length > 0 && items.every(i => i.kind === 'LEAVE');

  return (
    <Card className="border-2 border-violet-400 bg-violet-50/40 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-violet-950">
          <FlaskConical className="h-4 w-4 text-violet-700" />
          What-If Simulation Mode — Nothing is saved to the database
        </div>
        <Button size="sm" variant="secondary" onClick={onDiscard}>
          <X className="h-3.5 w-3.5" /> Discard & Exit
        </Button>
      </div>

      {/* Add scenario control */}
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-violet-900">Scenario</label>
          <Select value={kind} onChange={e => setKind(e.target.value as ScenarioItem['kind'])} className="w-48 py-1 text-xs">
            <option value="SUNDAY_365">Start Sunday/365-day ops</option>
            <option value="LEAVE">Emergency leave</option>
            <option value="MIN_STAFF">Raise minimum staff</option>
            <option value="REMOVE_EMP">Remove employee</option>
          </Select>
        </div>

        {(kind === 'LEAVE' || kind === 'REMOVE_EMP') && (
          <div>
            <label className="mb-1 block text-[11px] font-medium text-violet-900">Employee</label>
            <Select value={empId} onChange={e => setEmpId(e.target.value)} className="w-48 py-1 text-xs">
              {c.activeEmployees.map(e => (
                <option key={e.id} value={e.id}>{e.name}</option>
              ))}
            </Select>
          </div>
        )}

        {(kind === 'SUNDAY_365' || kind === 'MIN_STAFF') && (
          <div>
            <label className="mb-1 block text-[11px] font-medium text-violet-900">Process</label>
            <Select value={procId} onChange={e => setProcId(e.target.value)} className="w-56 py-1 text-xs">
              {c.activeProcesses.map(p => (
                <option key={p.id} value={p.id}>{c.label(p)}</option>
              ))}
            </Select>
          </div>
        )}

        {kind === 'LEAVE' && (
          <div>
            <label className="mb-1 block text-[11px] font-medium text-violet-900">Date</label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} className="w-36 py-1 text-xs" />
          </div>
        )}

        {kind === 'MIN_STAFF' && (
          <div>
            <label className="mb-1 block text-[11px] font-medium text-violet-900">Min Staff</label>
            <Input type="number" min={1} value={minStaff} onChange={e => setMinStaff(Number(e.target.value))} className="w-20 py-1 text-xs" />
          </div>
        )}

        <Button size="sm" onClick={addItem} disabled={running}>
          <Plus className="h-3.5 w-3.5" /> Add Scenario
        </Button>

        <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-violet-900 cursor-pointer">
          <input
            type="checkbox"
            checked={regenerate}
            onChange={e => {
              setRegenerate(e.target.checked);
              void recompute(items, e.target.checked);
            }}
          />
          Compare regenerated roster
        </label>
      </div>

      {/* Stacked scenario pills */}
      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {items.map(it => (
            <span key={it.id} className="inline-flex items-center gap-1 rounded-full border border-violet-300 bg-white px-2.5 py-0.5 text-xs text-violet-950">
              {it.label}
              <button onClick={() => removeItem(it.id)} className="text-violet-500 hover:text-red-600 cursor-pointer">
                <Trash2 className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Results comparison */}
      {result && (
        <div className="space-y-2 rounded-md border border-violet-200 bg-white p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <Badge tone="neutral">Errors: {result.beforeCounts.errors} → {result.afterCounts.errors}</Badge>
              <Badge tone="neutral">Warnings: {result.beforeCounts.warnings} → {result.afterCounts.warnings}</Badge>
              <Badge tone={result.afterCounts.gaps > result.beforeCounts.gaps ? 'danger' : 'success'}>
                Gaps: {result.beforeCounts.gaps} → {result.afterCounts.gaps}
              </Badge>
              <Badge tone="info">Cell changes: {result.cellChanges.length}</Badge>
              <Badge tone="info">Coverage diffs: {result.coverageDiff.length}</Badge>
            </div>
            {pureChangesOnly && (
              <Button
                size="sm"
                onClick={() =>
                  onApplyForReal(
                    items
                      .filter((x): x is Extract<ScenarioItem, { kind: 'LEAVE' }> => x.kind === 'LEAVE')
                      .map(x => ({
                        id: x.id,
                        type: 'LEAVE',
                        leave: { employeeId: x.employeeId, date: x.date, type: 'PLANNED' },
                        reason: x.label,
                      })),
                  )
                }
              >
                Apply for Real
              </Button>
            )}
          </div>
          {result.newIssues.length > 0 && (
            <div className="max-h-32 overflow-y-auto border-t border-slate-100 pt-2 text-red-800">
              {result.newIssues.slice(0, 6).map(i => (
                <div key={i.id}>• [{i.severity}] {i.message}</div>
              ))}
              {result.newIssues.length > 6 && <div className="text-slate-500">...and {result.newIssues.length - 6} more</div>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
