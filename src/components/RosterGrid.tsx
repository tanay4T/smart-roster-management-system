import { AlertTriangle, ChevronDown, ChevronRight, ShieldCheck } from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { DAY, dow, monthDates, type Employee, type Status } from '../engine';
import { statusShortCode, type RosterSnapshotData } from '../lib/roster-api';

const STATUS_STYLE: Record<Status, string> = {
  WORK: 'bg-white text-emerald-700',
  WEEKLY_OFF: 'bg-slate-200 text-slate-700 font-semibold',
  HOLIDAY: 'bg-blue-100 text-blue-800 font-semibold',
  LEAVE: 'bg-amber-100 text-amber-900 font-bold',
  COMP_OFF: 'bg-purple-100 text-purple-900 font-bold',
};

export function RosterLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600">
      <span className="font-semibold text-slate-800">Legend:</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3.5 w-3.5 rounded border border-slate-300 bg-white text-center text-[9px] leading-3 text-emerald-700">·</span> Work</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block rounded bg-slate-200 px-1 font-semibold text-slate-700">WO</span> Weekly Off</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block rounded bg-blue-100 px-1 font-semibold text-blue-800">PH</span> Public Holiday</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block rounded bg-amber-100 px-1 font-bold text-amber-900">L</span> Leave</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block rounded bg-purple-100 px-1 font-bold text-purple-900">CO</span> Comp-Off</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-teal-500" /> Covering</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded border-2 border-red-500" /> Error</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded border-2 border-amber-400" /> Warning</span>
      <span className="ml-2 border-l border-slate-200 pl-3 font-medium text-slate-700">Heatmap:</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded bg-emerald-100 border border-emerald-300" /> Staffed</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded bg-amber-100 border border-amber-300" /> Via Cover</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded bg-red-100 border border-red-400" /> Gap</span>
      <span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-3 rounded bg-slate-100 border border-slate-200" /> Off</span>
    </div>
  );
}

export function RosterSkeleton() {
  return (
    <div className="space-y-4 animate-page-in">
      <div className="h-12 w-full rounded-lg border border-slate-200 bg-white/80 p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="h-5 w-64 rounded bg-slate-200/80 dark:bg-slate-800" />
      </div>
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="h-4 w-48 rounded bg-slate-200/80 dark:bg-slate-800" />
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="flex items-center gap-2 px-4 py-2.5">
              <div className="h-4 w-36 rounded bg-slate-200/70 dark:bg-slate-800" />
              <div className="flex flex-1 gap-1 overflow-hidden">
                {Array.from({ length: 18 }).map((__, j) => (
                  <div key={j} className="h-6 w-7 shrink-0 rounded bg-slate-100 dark:bg-slate-800/60" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function RosterGrid({
  snapshot,
  employees,
  coveringIds = new Set<string>(),
  brandContextId,
  selectedCell,
  highlightedCell,
  density = 'comfortable',
  onSelectCell,
}: {
  snapshot: RosterSnapshotData;
  employees: Employee[];
  coveringIds?: Set<string>;
  brandContextId?: string;
  selectedCell: string | null;
  highlightedCell: string | null;
  density?: 'compact' | 'comfortable';
  onSelectCell: (empId: string, date: string) => void;
}) {
  const dates = useMemo(() => monthDates(snapshot.month), [snapshot.month]);
  const [collapsedPods, setCollapsedPods] = useState<Set<string>>(new Set());
  const [hoverPos, setHoverPos] = useState<{ empId: string; date: string } | null>(null);
  const cellRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const rowHeightClass = density === 'compact' ? 'h-6' : 'h-8';

  const podById = useMemo(() => new Map(snapshot.dataset.pods.map(p => [p.id, p])), [snapshot.dataset.pods]);
  const empById = useMemo(() => new Map(snapshot.dataset.employees.map(e => [e.id, e])), [snapshot.dataset.employees]);
  const brandById = useMemo(() => new Map(snapshot.dataset.brands.map(b => [b.id, b])), [snapshot.dataset.brands]);
  const procById = useMemo(() => new Map(snapshot.dataset.processes.map(p => [p.id, p])), [snapshot.dataset.processes]);

  const otherBrandsByEmp = useMemo(() => {
    if (!brandContextId) return new Map<string, string[]>();
    const m = new Map<string, Set<string>>();
    for (const a of snapshot.dataset.assignments) {
      const p = procById.get(a.processId);
      if (!p || p.brandId === brandContextId) continue;
      if (!m.has(a.employeeId)) m.set(a.employeeId, new Set());
      m.get(a.employeeId)!.add(brandById.get(p.brandId)?.name ?? p.brandId);
    }
    const out = new Map<string, string[]>();
    for (const [k, s] of m) out.set(k, [...s]);
    return out;
  }, [brandContextId, snapshot.dataset.assignments, procById, brandById]);

  const groupedByPod = useMemo(() => {
    const groups = new Map<string, Employee[]>();
    for (const e of employees) {
      if (!groups.has(e.podId)) groups.set(e.podId, []);
      groups.get(e.podId)!.push(e);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [employees]);

  const flatEmpIds = useMemo(
    () =>
      groupedByPod.flatMap(([podId, emps]) =>
        collapsedPods.has(podId) ? [] : emps.map(e => e.id),
      ),
    [groupedByPod, collapsedPods],
  );

  const dailyWorkingTotals = useMemo(() => {
    return dates.map(d => employees.filter(e => snapshot.roster.entries[e.id]?.[d] === 'WORK').length);
  }, [dates, employees, snapshot.roster.entries]);

  function handleKeyDown(ev: React.KeyboardEvent, empIdx: number, dateIdx: number) {
    let nEmp = empIdx;
    let nDate = dateIdx;
    if (ev.key === 'ArrowRight') nDate = Math.min(dates.length - 1, dateIdx + 1);
    else if (ev.key === 'ArrowLeft') nDate = Math.max(0, dateIdx - 1);
    else if (ev.key === 'ArrowDown') nEmp = Math.min(flatEmpIds.length - 1, empIdx + 1);
    else if (ev.key === 'ArrowUp') nEmp = Math.max(0, empIdx - 1);
    else return;
    ev.preventDefault();
    const target = cellRefs.current.get(`${flatEmpIds[nEmp]}|${dates[nDate]}`);
    target?.focus();
  }

  if (employees.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-white py-8 text-center text-sm text-slate-500">
        No employees match this filter.
      </div>
    );
  }

  let visibleRowIndex = -1;

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-max min-w-full border-collapse text-xs">
          <thead className="sticky top-0 z-20 bg-slate-50">
            <tr className="border-b border-slate-200">
              <th className="sticky left-0 z-30 w-[210px] min-w-[210px] border-r border-slate-200 bg-slate-50 px-3 py-2 text-left font-semibold text-slate-700">
                Employee ({employees.length})
              </th>
              {dates.map(d => {
                const dayIdx = dow(d);
                const isWeekend = dayIdx === 0 || dayIdx === 6;
                const holName = snapshot.holidayByDate.get(d);
                return (
                  <th
                    key={d}
                    title={holName ? `${d}: ${holName}` : `${d} (${DAY[dayIdx]})`}
                    className={`w-[36px] min-w-[36px] border-r border-slate-100 px-0.5 py-1.5 text-center font-medium ${
                      holName
                        ? 'bg-blue-100 text-blue-900'
                        : isWeekend
                        ? 'bg-slate-200/70 text-slate-700'
                        : 'text-slate-600'
                    }`}
                  >
                    <div className="text-[11px] font-semibold leading-tight">{d.slice(8)}</div>
                    <div className="text-[9px] uppercase leading-tight opacity-75">{DAY[dayIdx][0]}</div>
                  </th>
                );
              })}
              <th className="border-l border-slate-200 bg-slate-50 px-2 py-2 text-center font-semibold text-slate-700">W</th>
              <th className="bg-slate-50 px-2 py-2 text-center font-semibold text-slate-700">R</th>
              <th className="bg-slate-50 px-2 py-2 text-center font-semibold text-slate-700">Cov</th>
              <th className="bg-slate-50 px-2 py-2 text-center font-semibold text-slate-700">!</th>
            </tr>
          </thead>

          <tbody>
            {groupedByPod.map(([podId, podEmps]) => {
              const pod = podById.get(podId);
              const leadName = pod?.leadId ? empById.get(pod.leadId)?.name : undefined;
              const collapsed = collapsedPods.has(podId);
              return (
                <React.Fragment key={podId}>
                  <tr className="border-b border-slate-200 bg-slate-100/90">
                    <td
                      colSpan={dates.length + 5}
                      className="sticky left-0 z-10 px-3 py-1.5 font-semibold text-slate-800"
                    >
                      <button
                        onClick={() =>
                          setCollapsedPods(prev => {
                            const next = new Set(prev);
                            if (next.has(podId)) next.delete(podId);
                            else next.add(podId);
                            return next;
                          })
                        }
                        className="inline-flex items-center gap-1.5 cursor-pointer hover:text-slate-950"
                      >
                        {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        <span>{pod?.name ?? podId}</span>
                        {leadName && <span className="text-[11px] font-normal text-slate-500">· Lead: {leadName}</span>}
                        <span className="text-[11px] font-normal text-slate-500">({podEmps.length})</span>
                      </button>
                    </td>
                  </tr>

                  {!collapsed &&
                    podEmps.map(emp => {
                      visibleRowIndex++;
                      const curRowIdx = visibleRowIndex;
                      const empIssues = snapshot.issuesByEmp.get(emp.id) ?? [];
                      const hasErr = empIssues.some(i => i.severity === 'ERROR');
                      const hasWarn = empIssues.some(i => i.severity === 'WARNING');
                      const empStat = snapshot.fairness.employees.find(f => f.employeeId === emp.id);
                      const workDays = empStat?.workingDays ?? 0;
                      const restDays = (empStat?.weeklyOffs ?? 0) + (empStat?.leaveDays ?? 0) + (empStat?.compOffDays ?? 0) + (empStat?.holidayDays ?? 0);
                      const covers = snapshot.coverTotalsByEmp.get(emp.id) ?? 0;
                      const otherBrands = otherBrandsByEmp.get(emp.id) ?? [];

                      return (
                        <tr
                          key={emp.id}
                          className={`border-b border-slate-100 transition-colors ${
                            hoverPos?.empId === emp.id ? 'bg-indigo-50/60' : 'hover:bg-slate-50/60'
                          }`}
                        >
                          <td className="sticky left-0 z-10 w-[210px] min-w-[210px] border-r border-slate-200 bg-white px-3 py-1.5">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-slate-900">{emp.name}</span>
                              {emp.isLead && <span title="Pod Lead"><ShieldCheck className="h-3 w-3 shrink-0 text-blue-600" /></span>}
                              {coveringIds.has(emp.id) && (
                                <span className="rounded bg-teal-100 px-1 text-[9px] font-semibold text-teal-800">Cover</span>
                              )}
                            </div>
                            {otherBrands.length > 0 && (
                              <div className="truncate text-[10px] text-slate-500">also on: {otherBrands.join(', ')}</div>
                            )}
                          </td>

                          {dates.map((d, dIdx) => {
                            const st = snapshot.roster.entries[emp.id]?.[d] ?? 'WORK';
                            const cellKey = `${emp.id}|${d}`;
                            const given = snapshot.coversGivenByEmpDate.get(cellKey) ?? [];
                            const cIssues = snapshot.issuesByEmpDate.get(cellKey) ?? [];
                            const cellErr = cIssues.some(i => i.severity === 'ERROR');
                            const cellWarn = !cellErr && cIssues.some(i => i.severity === 'WARNING');
                            const isSelected = selectedCell === `emp:${emp.id}:${d}`;
                            const isHighlighted = highlightedCell === `emp:${emp.id}:${d}`;
                            const coverNames = given
                              .map(cv => {
                                const p = procById.get(cv.processId);
                                return p ? `${brandById.get(p.brandId)?.name ?? p.brandId} · ${p.name}` : cv.processId;
                              })
                              .join(', ');
                            const tooltip = [
                              `${emp.name} — ${d} (${DAY[dow(d)]}): ${st}`,
                              given.length ? `Covering: ${coverNames}` : '',
                              ...cIssues.map(i => `[${i.severity}] ${i.message}`),
                            ]
                              .filter(Boolean)
                              .join('\n');

                            const isCrosshair = hoverPos?.empId === emp.id || hoverPos?.date === d;
                            const isLockedCell = st === 'LEAVE' || st === 'COMP_OFF' || st === 'HOLIDAY';
                            return (
                              <td
                                key={d}
                                className={`border-r border-slate-100 p-0 text-center ${
                                  hoverPos?.date === d ? 'bg-indigo-50/40' : ''
                                }`}
                              >
                                <button
                                  ref={el => {
                                    if (el) cellRefs.current.set(cellKey, el);
                                    else cellRefs.current.delete(cellKey);
                                  }}
                                  id={`cell-emp-${emp.id}-${d}`}
                                  type="button"
                                  title={tooltip}
                                  onMouseEnter={() => setHoverPos({ empId: emp.id, date: d })}
                                  onMouseLeave={() => setHoverPos(null)}
                                  onClick={() => onSelectCell(emp.id, d)}
                                  onKeyDown={ev => handleKeyDown(ev, curRowIdx, dIdx)}
                                  className={`relative flex ${rowHeightClass} w-[36px] items-center justify-center text-[10px] tabular-nums transition-shadow focus:z-20 focus:outline-none focus:ring-2 focus:ring-indigo-600 ${
                                    isLockedCell ? 'cursor-not-allowed' : 'cursor-cell'
                                  } ${STATUS_STYLE[st]} ${
                                    isCrosshair && st === 'WORK' ? 'bg-indigo-50/70' : ''
                                  } ${
                                    cellErr ? 'ring-2 ring-inset ring-red-500' : cellWarn ? 'ring-2 ring-inset ring-amber-400' : ''
                                  } ${isSelected ? 'ring-2 ring-inset ring-indigo-700' : ''} ${
                                    isHighlighted ? 'z-20 animate-jump-pulse ring-2 ring-red-600' : ''
                                  }`}
                                >
                                  {st === 'WORK' ? <span className="text-emerald-500">·</span> : statusShortCode(st)}
                                  {given.length > 0 && (
                                    <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-teal-500" />
                                  )}
                                  {(cellErr || cellWarn) && (
                                    <span
                                      className={`absolute bottom-0.5 left-0.5 h-1.5 w-1.5 rounded-full ${
                                        cellErr ? 'bg-red-600' : 'bg-amber-500'
                                      }`}
                                    />
                                  )}
                                </button>
                              </td>
                            );
                          })}

                          <td className="border-l border-slate-200 px-2 text-center font-mono text-[11px]">{workDays}</td>
                          <td className="px-2 text-center font-mono text-[11px] text-slate-500">{restDays}</td>
                          <td className="px-2 text-center font-mono text-[11px] text-teal-700">{covers || ''}</td>
                          <td className="px-2 text-center">
                            {(hasErr || hasWarn) && (
                              <AlertTriangle className={`mx-auto h-3.5 w-3.5 ${hasErr ? 'text-red-600' : 'text-amber-500'}`} />
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </React.Fragment>
              );
            })}
          </tbody>

          <tfoot>
            <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-700">
              <td className="sticky left-0 z-10 border-r border-slate-200 bg-slate-50 px-3 py-1.5">Working / day</td>
              {dailyWorkingTotals.map((cnt, idx) => (
                <td key={dates[idx]} className="border-r border-slate-100 py-1.5 text-center font-mono text-[10px]">
                  {cnt}
                </td>
              ))}
              <td colSpan={4} />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
