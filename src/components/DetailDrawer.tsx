import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Ctx, DAY, dow, monthDates, weekStart, type Status } from '../engine';
import { runDryRunPreview, type DryRunResult } from '../lib/operations-api';
import type { RosterSnapshotData } from '../lib/roster-api';
import { Badge, Button, Input } from './ui';

export function DetailDrawer({
  snapshot,
  selectedCell,
  onClose,
  onSaveManualEdit,
  onApplySuggestion,
  onOpenLeaveFor,
  busy,
}: {
  snapshot: RosterSnapshotData;
  selectedCell: string | null;
  onClose: () => void;
  onSaveManualEdit: (params: {
    employeeId: string;
    editKind: 'SET_STATUS' | 'ADD_COVER' | 'REMOVE_COVER' | 'SWAP_OFF';
    date?: string;
    status?: Status;
    swap?: { from: string; to: string };
    reason: string;
  }) => Promise<void>;
  onApplySuggestion: (suggestionId: string) => Promise<void>;
  onOpenLeaveFor: (employeeId: string, date: string) => void;
  busy?: boolean;
}) {
  const [nextStatus, setNextStatus] = useState<Status | null>(null);
  const [reason, setReason] = useState('');
  const [showExplain, setShowExplain] = useState(false);
  const [preview, setPreview] = useState<DryRunResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const parsed = useMemo(() => {
    if (!selectedCell) return null;
    const [kind, id, date] = selectedCell.split(':');
    return { kind, id, date };
  }, [selectedCell]);

  useEffect(() => {
    setNextStatus(null);
    setReason('');
    setShowExplain(false);
    setPreview(null);
  }, [selectedCell]);

  // Debounced dry-run validation (6.1)
  useEffect(() => {
    if (!parsed || parsed.kind !== 'emp' || !nextStatus) {
      setPreview(null);
      return;
    }
    const cur = snapshot.roster.entries[parsed.id]?.[parsed.date];
    if (nextStatus === cur) {
      setPreview(null);
      return;
    }
    const t = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const res = await runDryRunPreview(
          snapshot,
          [{ id: 'dry-edit', type: 'MANUAL_EDIT', editKind: 'SET_STATUS', employeeId: parsed.id, date: parsed.date, status: nextStatus }],
          false,
        );
        setPreview(res);
      } finally {
        setPreviewLoading(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [parsed, nextStatus, snapshot]);

  if (!parsed) return null;
  const { kind, id, date } = parsed;
  const empById = new Map(snapshot.dataset.employees.map(e => [e.id, e]));
  const procById = new Map(snapshot.dataset.processes.map(p => [p.id, p]));
  const brandById = new Map(snapshot.dataset.brands.map(b => [b.id, b]));
  const isPublished = snapshot.status === 'PUBLISHED';

  if (kind === 'emp') {
    const emp = empById.get(id);
    if (!emp) return null;
    const status = snapshot.roster.entries[id]?.[date] ?? 'WORK';
    const isLeaveCell = status === 'LEAVE' || status === 'COMP_OFF';
    const given = snapshot.coversGivenByEmpDate.get(`${id}|${date}`) ?? [];
    const empProcIds = snapshot.dataset.assignments.filter(a => a.employeeId === id).map(a => a.processId);
    const issues = snapshot.issuesByEmpDate.get(`${id}|${date}`) ?? [];
    const holName = snapshot.holidayByDate.get(date);
    const c = new Ctx(snapshot.dataset);

    const sameWeekWorkDays = monthDates(snapshot.month).filter(
      d => weekStart(d) === weekStart(date) && d !== date && snapshot.roster.entries[id]?.[d] === 'WORK',
    );

    const explainText =
      status === 'HOLIDAY'
        ? `Public holiday (${holName ?? date}) — all assigned processes are closed.`
        : status === 'LEAVE'
        ? 'Approved planned leave. Remove the leave from the Leave workflow or History to change this day.'
        : status === 'COMP_OFF'
        ? 'Approved comp-off. Extra rest that does not consume the weekly-off quota.'
        : status === 'WEEKLY_OFF'
        ? emp.fixedWeeklyOff === dow(date)
          ? `Pinned weekly off (${DAY[dow(date)]}). Placed before flexible weekly offs.`
          : 'Weekly off placed by the scheduler or manual edit.'
        : empProcIds.length === 0
        ? 'WORK because pod leads follow Mon–Sat operating hours (excluding public holidays).'
        : `WORK because ${empProcIds.map(pid => c.label(procById.get(pid)!)).join(', ')} operate(s) on ${DAY[dow(date)]}.`;

    const canSave = Boolean(nextStatus && nextStatus !== status && (!isPublished || reason.trim().length > 0));

    return (
      <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-xl">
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
          {/* Status + Explain */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Current:</span>
              <Badge tone={status === 'WORK' ? 'success' : status === 'LEAVE' ? 'warning' : status === 'COMP_OFF' ? 'info' : 'neutral'}>
                {status}
              </Badge>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setShowExplain(v => !v)}>
              <Info className="h-3.5 w-3.5" /> Explain
            </Button>
          </div>
          {showExplain && (
            <div className="rounded-md border border-blue-200 bg-blue-50 p-2.5 text-xs text-blue-900">
              {explainText}
            </div>
          )}

          {/* 6.1 Manual Edit Controls */}
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">Manual Edit</span>
              {!isLeaveCell && (
                <button
                  onClick={() => onOpenLeaveFor(id, date)}
                  className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                >
                  + Add Leave instead
                </button>
              )}
            </div>

            {isLeaveCell ? (
              <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                Leave/Comp-off cells are read-only here. Remove the leave to change this day.
              </div>
            ) : (
              <>
                <div className="flex gap-2">
                  {(['WORK', 'WEEKLY_OFF'] as Status[]).map(st => (
                    <Button
                      key={st}
                      size="sm"
                      variant={(nextStatus ?? status) === st ? 'primary' : 'secondary'}
                      onClick={() => setNextStatus(st)}
                    >
                      {st === 'WORK' ? 'Set WORK' : 'Set WEEKLY_OFF'}
                    </Button>
                  ))}
                </div>

                {/* Live Impact Box */}
                {previewLoading && <div className="text-xs text-slate-500">Checking live impact...</div>}
                {preview && !previewLoading && (
                  <div
                    className={`rounded-md border p-2.5 text-xs ${
                      preview.newIssues.some(i => i.severity === 'ERROR')
                        ? 'border-red-300 bg-red-50 text-red-900'
                        : 'border-emerald-300 bg-emerald-50 text-emerald-900'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {preview.newIssues.some(i => i.severity === 'ERROR') ? (
                        <AlertCircle className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {preview.newIssues.length === 0
                        ? 'No new issues created by this edit.'
                        : `${preview.newIssues.filter(i => i.severity === 'ERROR').length} new error(s), ${preview.newIssues.filter(i => i.severity === 'WARNING').length} new warning(s)`}
                    </div>
                    {preview.newIssues.slice(0, 3).map(iss => (
                      <div key={iss.id} className="mt-1">• {iss.message}</div>
                    ))}
                    {preview.droppedCovers.length > 0 && (
                      <div className="mt-1 font-medium text-amber-800">
                        Drops {preview.droppedCovers.length} cover booking(s).
                      </div>
                    )}
                  </div>
                )}

                {nextStatus && nextStatus !== status && (
                  <div className="space-y-2">
                    <Input
                      value={reason}
                      onChange={e => setReason(e.target.value)}
                      placeholder={isPublished ? 'Reason (required for published roster)...' : 'Optional reason...'}
                    />
                    <Button
                      size="sm"
                      disabled={!canSave || busy}
                      onClick={() =>
                        onSaveManualEdit({
                          employeeId: id,
                          editKind: 'SET_STATUS',
                          date,
                          status: nextStatus,
                          reason: reason.trim() || `Manual edit: ${emp.name} ${date} -> ${nextStatus}`,
                        })
                      }
                    >
                      {busy ? 'Saving...' : 'Save Change'}
                    </Button>
                  </div>
                )}

                {/* Swap Off Quick Tool */}
                {status === 'WEEKLY_OFF' && sameWeekWorkDays.length > 0 && (
                  <div className="border-t border-slate-200 pt-2">
                    <div className="text-[11px] font-medium text-slate-600">Swap weekly off to another day this week:</div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {sameWeekWorkDays.map(d2 => (
                        <Button
                          key={d2}
                          size="sm"
                          variant="secondary"
                          disabled={busy || (isPublished && !reason.trim())}
                          onClick={() =>
                            onSaveManualEdit({
                              employeeId: id,
                              editKind: 'SWAP_OFF',
                              swap: { from: date, to: d2 },
                              reason: reason.trim() || `Swapped ${emp.name}'s off from ${date} to ${d2}`,
                            })
                          }
                        >
                          {d2.slice(8)} {DAY[dow(d2)]}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Assigned Processes Coverage */}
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

  // Process cell drawer (with live Apply Suggestion!)
  const procRow = snapshot.coverageByProc.get(id);
  const cell = procRow?.dayMap.get(date);
  if (!procRow || !cell) return null;
  const assignedIds = snapshot.dataset.assignments.filter(a => a.processId === id).map(a => a.employeeId);
  const procIssues = snapshot.issuesByProcDate.get(`${id}|${date}`) ?? [];

  return (
    <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-xl">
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
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Ranked Suggestions</div>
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
                      {sg.apply && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          className="mt-2"
                          onClick={() => onApplySuggestion(sg.id)}
                        >
                          {busy ? 'Applying...' : 'Apply'}
                        </Button>
                      )}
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
