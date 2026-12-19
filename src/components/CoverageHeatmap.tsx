import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { DAY, dow, monthDates } from '../engine';
import type { CoverageState, ProcessCoverageRow, RosterSnapshotData } from '../lib/roster-api';

const STATE_CLASS: Record<CoverageState, string> = {
  OK: 'bg-emerald-50 text-emerald-800',
  COVERED: 'bg-amber-100 text-amber-900 font-semibold',
  GAP: 'bg-red-100 text-red-900 font-bold ring-1 ring-inset ring-red-400',
  OFF: 'bg-slate-100 text-slate-400',
};

const WORST_ORDER: Record<CoverageState, number> = { OFF: 0, OK: 1, COVERED: 2, GAP: 3 };

export function CoverageHeatmap({
  snapshot,
  rows,
  gapsOnly,
  onToggleGapsOnly,
  selectedCell,
  highlightedCell,
  onSelectProcCell,
}: {
  snapshot: RosterSnapshotData;
  rows: ProcessCoverageRow[];
  gapsOnly: boolean;
  onToggleGapsOnly: (next: boolean) => void;
  selectedCell: string | null;
  highlightedCell: string | null;
  onSelectProcCell: (processId: string, date: string) => void;
}) {
  const dates = useMemo(() => monthDates(snapshot.month), [snapshot.month]);
  const [collapsedBrands, setCollapsedBrands] = useState<Set<string>>(new Set());
  const empById = useMemo(() => new Map(snapshot.dataset.employees.map(e => [e.id, e])), [snapshot.dataset.employees]);

  const visibleRows = useMemo(() => (gapsOnly ? rows.filter(r => r.gapCount > 0) : rows), [rows, gapsOnly]);

  const groupedByBrand = useMemo(() => {
    const m = new Map<string, { brandId: string; brandName: string; procs: ProcessCoverageRow[] }>();
    for (const r of visibleRows) {
      if (!m.has(r.brandId)) m.set(r.brandId, { brandId: r.brandId, brandName: r.brandName, procs: [] });
      m.get(r.brandId)!.procs.push(r);
    }
    return [...m.values()];
  }, [visibleRows]);

  const dailyGapTotals = useMemo(() => {
    return dates.map(d => visibleRows.filter(r => r.dayMap.get(d)?.state === 'GAP').length);
  }, [dates, visibleRows]);

  const totalGaps = dailyGapTotals.reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-sm">
          <h2 className="font-semibold text-slate-900">Coverage Heatmap</h2>
          <span className="text-xs text-slate-500">
            {totalGaps} gap cell(s) across {visibleRows.length} process(es)
          </span>
        </div>
        <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
          <input type="checkbox" checked={gapsOnly} onChange={e => onToggleGapsOnly(e.target.checked)} />
          Gaps only
        </label>
      </div>

      {visibleRows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white py-6 text-center text-sm text-emerald-700">
          {gapsOnly ? 'Zero coverage gaps for this view.' : 'No processes to display.'}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-max min-w-full border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-slate-50">
                <tr className="border-b border-slate-200">
                  <th className="sticky left-0 z-30 w-[210px] min-w-[210px] border-r border-slate-200 bg-slate-50 px-3 py-2 text-left font-semibold text-slate-700">
                    Brand / Process
                  </th>
                  {dates.map(d => {
                    const dayIdx = dow(d);
                    const holName = snapshot.holidayByDate.get(d);
                    return (
                      <th
                        key={d}
                        title={holName ? `${d}: ${holName}` : `${d} (${DAY[dayIdx]})`}
                        className={`w-[36px] min-w-[36px] border-r border-slate-100 px-0.5 py-1.5 text-center font-medium ${
                          holName ? 'bg-blue-100 text-blue-900' : dayIdx === 0 || dayIdx === 6 ? 'bg-slate-200/70' : 'text-slate-600'
                        }`}
                      >
                        <div className="text-[11px] font-semibold leading-tight">{d.slice(8)}</div>
                        <div className="text-[9px] uppercase leading-tight opacity-75">{DAY[dayIdx][0]}</div>
                      </th>
                    );
                  })}
                  <th className="border-l border-slate-200 bg-slate-50 px-2 py-2 text-center font-semibold text-slate-700">Gaps</th>
                </tr>
              </thead>

              <tbody>
                {groupedByBrand.map(group => {
                  const collapsed = collapsedBrands.has(group.brandId);
                  const brandGapTotal = group.procs.reduce((a, p) => a + p.gapCount, 0);
                  return (
                    <React.Fragment key={group.brandId}>
                      {/* Brand rollup row */}
                      <tr className="border-b border-slate-200 bg-slate-50/90">
                        <td className="sticky left-0 z-10 w-[210px] min-w-[210px] border-r border-slate-200 bg-slate-50 px-3 py-1 font-semibold text-slate-800">
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedBrands(prev => {
                                const next = new Set(prev);
                                if (next.has(group.brandId)) next.delete(group.brandId);
                                else next.add(group.brandId);
                                return next;
                              })
                            }
                            className="inline-flex w-full items-center gap-1 text-left cursor-pointer"
                          >
                            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            <span className="truncate">{group.brandName}</span>
                          </button>
                        </td>
                        {dates.map(d => {
                          let worst: CoverageState = 'OFF';
                          for (const p of group.procs) {
                            const st = p.dayMap.get(d)?.state ?? 'OFF';
                            if (WORST_ORDER[st] > WORST_ORDER[worst]) worst = st;
                          }
                          return (
                            <td
                              key={d}
                              className={`border-r border-slate-100 py-1 text-center text-[9px] ${
                                collapsed ? STATE_CLASS[worst] : 'bg-slate-50'
                              }`}
                            >
                              {collapsed ? (worst === 'GAP' ? '!' : worst === 'COVERED' ? 'C' : worst === 'OK' ? '✓' : '—') : ''}
                            </td>
                          );
                        })}
                        <td className={`border-l border-slate-200 px-2 text-center font-mono text-[11px] ${brandGapTotal ? 'font-bold text-red-700' : 'text-slate-400'}`}>
                          {brandGapTotal || 0}
                        </td>
                      </tr>

                      {!collapsed &&
                        group.procs.map(proc => {
                          const structIssues = snapshot.structuralByProc.get(proc.processId) ?? [];
                          return (
                            <tr key={proc.processId} className="border-b border-slate-100">
                              <td className="sticky left-0 z-10 w-[210px] min-w-[210px] border-r border-slate-200 bg-white px-5 py-1.5">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="truncate font-medium text-slate-800">{proc.processName}</span>
                                  {structIssues.length > 0 && (
                                    <span
                                      title={structIssues.map(i => i.message).join('\n')}
                                      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-50 px-1 py-0.5 text-[9px] font-medium text-amber-800 border border-amber-200"
                                    >
                                      <AlertTriangle className="h-2.5 w-2.5" /> Risk
                                    </span>
                                  )}
                                </div>
                              </td>
                              {proc.days.map(cell => {
                                const isSel = selectedCell === `proc:${proc.processId}:${cell.date}`;
                                const isHi = highlightedCell === `proc:${proc.processId}:${cell.date}`;
                                const coverNames = cell.coverStaff.map(cv => empById.get(cv.employeeId)?.name ?? cv.employeeId).join(', ');
                                const tooltip =
                                  cell.state === 'OFF'
                                    ? `${proc.label} — ${cell.date}: Not operating`
                                    : `${proc.label} — ${cell.date}: ${cell.have}/${cell.required} (${cell.directHave} assigned${coverNames ? `, stand-in: ${coverNames}` : ''})`;

                                return (
                                  <td key={cell.date} className="border-r border-slate-100 p-0 text-center">
                                    <button
                                      id={`cell-proc-${proc.processId}-${cell.date}`}
                                      type="button"
                                      title={tooltip}
                                      onClick={() => onSelectProcCell(proc.processId, cell.date)}
                                      className={`heat-cell flex h-7 w-[36px] items-center justify-center font-mono text-[10px] tabular-nums cursor-pointer ${STATE_CLASS[cell.state]} ${
                                        isSel ? 'ring-2 ring-inset ring-indigo-700' : ''
                                      } ${isHi ? 'z-20 animate-jump-pulse ring-2 ring-red-600' : ''}`}
                                    >
                                      {cell.state === 'OFF' ? '—' : `${cell.have}/${cell.required}`}
                                    </button>
                                  </td>
                                );
                              })}
                              <td className={`border-l border-slate-200 px-2 text-center font-mono text-[11px] ${proc.gapCount ? 'font-bold text-red-700' : 'text-slate-400'}`}>
                                {proc.gapCount || 0}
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
                  <td className="sticky left-0 z-10 border-r border-slate-200 bg-slate-50 px-3 py-1.5">Gaps / day</td>
                  {dailyGapTotals.map((cnt, idx) => (
                    <td
                      key={dates[idx]}
                      className={`border-r border-slate-100 py-1.5 text-center font-mono text-[10px] ${cnt ? 'font-bold text-red-700' : 'text-slate-400'}`}
                    >
                      {cnt || ''}
                    </td>
                  ))}
                  <td className={`border-l border-slate-200 px-2 text-center font-mono text-[11px] ${totalGaps ? 'font-bold text-red-700' : 'text-slate-400'}`}>
                    {totalGaps}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
