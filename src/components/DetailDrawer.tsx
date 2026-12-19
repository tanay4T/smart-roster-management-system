import { X } from 'lucide-react';
import { DAY, dow, weekStart } from '../engine';
import type { RosterSnapshotData } from '../lib/roster-api';
import { Badge, Button } from './ui';

export function DetailDrawer({
  snapshot,
  selectedCell,
  onClose,
}: {
  snapshot: RosterSnapshotData;
  selectedCell: string | null;
  onClose: () => void;
}) {
  if (!selectedCell) return null;
  const [kind, id, date] = selectedCell.split(':');
  const empById = new Map(snapshot.dataset.employees.map(e => [e.id, e]));
  const procById = new Map(snapshot.dataset.processes.map(p => [p.id, p]));
  const brandById = new Map(snapshot.dataset.brands.map(b => [b.id, b]));

  if (kind === 'emp') {
    const emp = empById.get(id);
    if (!emp) return null;
    const status = snapshot.roster.entries[id]?.[date] ?? 'WORK';
    const given = snapshot.coversGivenByEmpDate.get(`${id}|${date}`) ?? [];
    const empProcIds = snapshot.dataset.assignments.filter(a => a.employeeId === id).map(a => a.processId);
    const issues = snapshot.issuesByEmpDate.get(`${id}|${date}`) ?? [];
    const holName = snapshot.holidayByDate.get(date);

    return (
      <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-sm flex-col border-l border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">{emp.name}</h3>
            <p className="text-xs text-slate-500">
              {date} ({DAY[dow(date)]}){holName ? ` · ${holName}` : ''}
            </p>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Scheduled Status</div>
            <div className="mt-1 flex items-center gap-2">
              <Badge tone={status === 'WORK' ? 'success' : status === 'LEAVE' ? 'warning' : status === 'COMP_OFF' ? 'info' : 'neutral'}>
                {status}
              </Badge>
              <span className="text-xs text-slate-400">(Read-only; edit controls arrive in Phase 6)</span>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Assigned Processes Coverage</div>
            <div className="mt-1.5 space-y-1.5">
              {empProcIds.length === 0 ? (
                <div className="text-xs text-slate-400">Pod lead / no direct processes assigned.</div>
              ) : (
                empProcIds.map(pid => {
                  const row = snapshot.coverageByProc.get(pid);
                  const cell = row?.dayMap.get(date);
                  if (!row || !cell) return null;
                  return (
                    <div key={pid} className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
                      <span className="font-medium text-slate-800">{row.label}</span>
                      <Badge tone={cell.state === 'GAP' ? 'danger' : cell.state === 'COVERED' ? 'warning' : cell.state === 'OK' ? 'success' : 'neutral'}>
                        {cell.state === 'OFF' ? 'Off' : `${cell.have}/${cell.required}`}
                      </Badge>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {given.length > 0 && (
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Covering Other Processes</div>
              <div className="mt-1.5 space-y-1">
                {given.map(cv => {
                  const p = procById.get(cv.processId);
                  return (
                    <div key={`${cv.processId}|${cv.date}`} className="rounded border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs text-teal-900">
                      {p ? `${brandById.get(p.brandId)?.name ?? p.brandId} · ${p.name}` : cv.processId}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {issues.length > 0 && (
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Issues on this day</div>
              <div className="mt-1.5 space-y-1.5">
                {issues.map(iss => (
                  <div key={iss.id} className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-900">
                    {iss.message}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="border-t border-slate-200 px-4 py-3 text-right">
          <Button size="sm" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  }

  // Process cell drawer
  const procRow = snapshot.coverageByProc.get(id);
  const cell = procRow?.dayMap.get(date);
  if (!procRow || !cell) return null;
  const assignedIds = snapshot.dataset.assignments.filter(a => a.processId === id).map(a => a.employeeId);
  const procIssues = snapshot.issuesByProcDate.get(`${id}|${date}`) ?? [];

  return (
    <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-sm flex-col border-l border-slate-200 bg-white shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{procRow.label}</h3>
          <p className="text-xs text-slate-500">
            {date} ({DAY[dow(date)]}) · Coverage {cell.have}/{cell.required}
          </p>
        </div>
        <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Assigned Staff on {date}</div>
          <div className="mt-1.5 space-y-1.5">
            {assignedIds.length === 0 ? (
              <div className="text-xs text-red-600">No staff assigned to this process.</div>
            ) : (
              assignedIds.map(eid => {
                const e = empById.get(eid);
                const st = snapshot.roster.entries[eid]?.[date] ?? 'WORK';
                return (
                  <div key={eid} className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
                    <span className="font-medium text-slate-800">{e?.name ?? eid}</span>
                    <Badge tone={st === 'WORK' ? 'success' : st === 'LEAVE' ? 'warning' : 'neutral'}>{st}</Badge>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {cell.coverStaff.length > 0 && (
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Backup Covers Working</div>
            <div className="mt-1.5 space-y-1">
              {cell.coverStaff.map(cv => (
                <div key={`${cv.employeeId}|${cv.date}`} className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                  {empById.get(cv.employeeId)?.name ?? cv.employeeId} (stand-in)
                </div>
              ))}
            </div>
          </div>
        )}

        {procIssues.length > 0 && (
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Suggestions</div>
            <div className="mt-1.5 space-y-2">
              {procIssues.flatMap(iss =>
                (iss.suggestions ?? []).map(sg => {
                  const cc = sg.apply?.covers?.[0];
                  const wkCnt = cc
                    ? snapshot.roster.covers.filter(
                        cv => cv.employeeId === cc.employeeId && weekStart(cv.date) === weekStart(cc.date),
                      ).length
                    : null;
                  return (
                    <div key={sg.id} className="rounded border border-slate-200 bg-slate-50 p-2.5 text-xs">
                      <div className="font-medium text-slate-900">{sg.label}</div>
                      {wkCnt !== null && (
                        <div className="mt-0.5 text-[11px] text-slate-500">Would hold {wkCnt + 1} cover(s) this week.</div>
                      )}
                      <Button size="sm" variant="secondary" disabled className="mt-2" title="Arrives in Phase 6.2">
                        Apply (Phase 6.2)
                      </Button>
                    </div>
                  );
                }),
              )}
            </div>
          </div>
        )}
      </div>
      <div className="border-t border-slate-200 px-4 py-3 text-right">
        <Button size="sm" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
