import { AlertCircle, CheckCircle2, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Ctx, type Leave } from '../engine';
import {
  computeBrandCapacity,
  runDryRunPreview,
  type DryRunResult,
} from '../lib/operations-api';
import type { RosterSnapshotData } from '../lib/roster-api';
import { Badge, Button, Input, Select } from './ui';

export function LeaveModal({
  open,
  snapshot,
  prefill,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  snapshot: RosterSnapshotData;
  prefill?: { employeeId: string; date: string; reason?: string } | null;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (params: { employeeId: string; date: string; leaveType: Leave['type']; reason: string }) => Promise<void>;
}) {
  const c = useMemo(() => new Ctx(snapshot.dataset), [snapshot.dataset]);
  const [empId, setEmpId] = useState(prefill?.employeeId ?? c.activeEmployees[0]?.id ?? '');
  const [date, setDate] = useState(prefill?.date ?? `${snapshot.month}-12`);
  const [leaveType, setLeaveType] = useState<Leave['type']>('PLANNED');
  const [reason, setReason] = useState(prefill?.reason ?? '');
  const [preview, setPreview] = useState<DryRunResult | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (prefill) {
      setEmpId(prefill.employeeId);
      setDate(prefill.date);
      setReason(prefill.reason ?? '');
    }
  }, [open, prefill]);

  // Live dry-run preview whenever employee / date / type changes
  useEffect(() => {
    if (!open || !empId || !date || !date.startsWith(snapshot.month)) {
      setPreview(null);
      return;
    }
    const t = setTimeout(async () => {
      setChecking(true);
      try {
        const res = await runDryRunPreview(
          snapshot,
          [{ id: 'dry-leave', type: 'LEAVE', leave: { employeeId: empId, date, type: leaveType } }],
          true,
        );
        setPreview(res);
      } finally {
        setChecking(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [open, empId, date, leaveType, snapshot]);

  const capacity = useMemo(() => {
    if (!open || !empId || !date || !date.startsWith(snapshot.month)) return [];
    return computeBrandCapacity(snapshot, empId, date);
  }, [open, empId, date, snapshot]);

  const overlappingLeave = useMemo(
    () => snapshot.dataset.leaves.some(l => l.employeeId === empId && l.date === date),
    [snapshot.dataset.leaves, empId, date],
  );

  if (!open) return null;
  const isPublished = snapshot.status === 'PUBLISHED';
  const outsideMonth = !date.startsWith(snapshot.month);

  function loadScenarioA() {
    const owner = c.staffOf.get('b01-cs')?.[0] ?? 'e06';
    setEmpId(owner);
    setDate(`${snapshot.month}-12`);
    setLeaveType('PLANNED');
    setReason('Scenario A: Sole owner of Zenith Apparel (365-day) takes leave');
  }

  function loadScenarioB() {
    const cs = c.staffOf.get('m1-cs')?.[0] ?? 'e23';
    setEmpId(cs);
    setDate(`${snapshot.month}-10`);
    setLeaveType('PLANNED');
    setReason('Scenario B: One of three on Aurora Cosmetics out on Sunday');
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Add Leave / Comp-Off</h3>
            <p className="text-xs text-slate-500">Live dry-run impact preview runs before saving anything.</p>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
          {/* Guided Demo Scenario Buttons */}
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue-200 bg-blue-50/70 p-2.5 text-xs">
            <span className="font-semibold text-blue-900">
              <Sparkles className="mr-1 inline h-3.5 w-3.5" /> Guided Demo:
            </span>
            <Button size="sm" variant="secondary" onClick={loadScenarioA}>
              Scenario A: Sole Owner Out
            </Button>
            <Button size="sm" variant="secondary" onClick={loadScenarioB}>
              Scenario B: 1 of 3 Team Out
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Employee</label>
              <Select value={empId} onChange={e => setEmpId(e.target.value)}>
                {c.activeEmployees.map(e => {
                  const brandCount = new Set((c.procsOf.get(e.id) ?? []).map(p => p.brandId)).size;
                  return (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.podId} · {brandCount} brand{brandCount === 1 ? '' : 's'})
                    </option>
                  );
                })}
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Date</label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Leave Type</label>
              <Select value={leaveType} onChange={e => setLeaveType(e.target.value as Leave['type'])}>
                <option value="PLANNED">Planned Leave (counts as weekly off)</option>
                <option value="COMP_OFF">Comp-Off (extra rest, does NOT replace WO)</option>
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Reason {isPublished ? '(required for published)' : '(optional)'}
              </label>
              <Input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Sick leave / family event" />
            </div>
          </div>

          {outsideMonth && (
            <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              Selected date is outside {snapshot.month}. Switch the active month to apply it directly to that month's roster.
            </div>
          )}
          {overlappingLeave && (
            <div className="rounded border border-red-200 bg-red-50 p-2.5 text-xs text-red-900">
              This employee already has an approved leave on {date}. Remove it first before adding a duplicate.
            </div>
          )}

          {/* Brand Capacity Card (Scenario B!) */}
          {capacity.length > 0 && (
            <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-semibold text-slate-800">Brand Capacity Evaluation ({date})</div>
              {capacity.map(cap => (
                <div key={`${cap.brandName}:${cap.processName}`} className="rounded border border-slate-200 bg-white p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {cap.brandName} · {cap.processName}
                    </span>
                    <Badge tone={cap.covered ? 'success' : 'danger'}>
                      After leave: {cap.haveAfter}/{cap.required}
                    </Badge>
                  </div>
                  <div className={`mt-1 font-medium ${cap.covered ? 'text-emerald-700' : 'text-amber-800'}`}>
                    {cap.verdict}
                  </div>
                  {cap.colleagues.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {cap.colleagues.map(col => (
                        <Badge key={col.name} tone={col.canCoverWithoutBreakingOwn ? 'info' : 'neutral'}>
                          {col.name}: {col.status}{col.canCoverWithoutBreakingOwn ? ' (can cover)' : ''}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Live Dry-Run Impact Box */}
          {checking && <div className="text-xs text-slate-500">Checking live coverage ripple...</div>}
          {preview && !checking && (
            <div
              className={`rounded-md border p-3 text-xs ${
                preview.newIssues.some(i => i.severity === 'ERROR')
                  ? 'border-red-300 bg-red-50 text-red-900'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-900'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                {preview.newIssues.some(i => i.severity === 'ERROR') ? (
                  <AlertCircle className="h-4 w-4" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {preview.newIssues.length === 0
                  ? 'No coverage impact on this day.'
                  : `${preview.newIssues.filter(i => i.severity === 'ERROR').length} new error(s) · ${preview.ripple.length} process-day ripple(s) · ${preview.droppedCovers.length} cover(s) dropped`}
              </div>
              {preview.newIssues.slice(0, 4).map(iss => (
                <div key={iss.id} className="mt-1">• {iss.message}</div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            disabled={busy || outsideMonth || overlappingLeave || (isPublished && !reason.trim())}
            onClick={() => onSubmit({ employeeId: empId, date, leaveType, reason: reason.trim() || `${leaveType} leave on ${date}` })}
          >
            {busy ? 'Saving...' : 'Submit Leave'}
          </Button>
        </div>
      </div>
    </div>
  );
}
