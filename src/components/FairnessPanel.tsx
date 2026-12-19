import { useMemo, useState } from 'react';
import type { EmployeeFairness, FairnessReport, ScheduleGroup } from '../engine';
import { Badge, Card } from './ui';

const GROUP_LABEL: Record<ScheduleGroup, string> = {
  '7_DAY': '7-Day Operations (365)',
  '6_DAY_EX_PH': '6/7-Day Except Holidays',
  '6_DAY_EX_SUN_PH': 'Mon–Sat (Sundays & PH Off)',
  LEAD: 'Pod Leads',
};

function stdDev(vals: number[], avg: number): number {
  if (vals.length < 2) return 0;
  const variance = vals.reduce((sum, v) => sum + (v - avg) ** 2, 0) / vals.length;
  return Math.sqrt(variance);
}

type SortKey = 'name' | 'workingDays' | 'weeklyOffs' | 'weekendRestDays' | 'sundaysWorked' | 'holidaysWorked' | 'coversGiven' | 'longestRun';

export function FairnessPanel({
  report,
  onSelectEmployee,
}: {
  report: FairnessReport;
  onSelectEmployee: (employeeId: string) => void;
}) {
  const [sortKey, setSortKey] = useState<SortKey>('workingDays');
  const [sortAsc, setSortAsc] = useState(false);

  const topCover = useMemo(() => {
    const sorted = [...report.employees].sort((a, b) => b.coversGiven - a.coversGiven);
    return sorted[0];
  }, [report.employees]);

  const sixDayGroup = report.byGroup.find(g => g.group === '6_DAY_EX_SUN_PH') ?? report.byGroup[0];

  function toggleSort(k: SortKey) {
    if (sortKey === k) setSortAsc(v => !v);
    else {
      setSortKey(k);
      setSortAsc(k === 'name');
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 text-sm text-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>Fairness Comparison (within operating-pattern groups)</strong>
            <p className="mt-0.5 text-xs text-slate-500">
              Employees are compared only against peers on similar calendars (7-day vs. 6-day). Cells outlined in amber are &gt;1 std dev from their group mean.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {sixDayGroup && (
              <Badge tone="info">
                Spread ({sixDayGroup.group}): {sixDayGroup.workingDays.spread}d
              </Badge>
            )}
            {topCover && topCover.coversGiven > 0 && (
              <Badge tone="warning">
                Most covers: {topCover.name} ({topCover.coversGiven})
              </Badge>
            )}
          </div>
        </div>
      </Card>

      {report.byGroup.map(group => {
        const emps = report.employees.filter(e => e.group === group.group);
        const workVals = emps.map(e => e.workingDays);
        const wkStd = stdDev(workVals, group.workingDays.avg);
        const maxWork = Math.max(1, group.workingDays.max);

        const sortedEmps = [...emps].sort((a: EmployeeFairness, b: EmployeeFairness) => {
          const av = a[sortKey];
          const bv = b[sortKey];
          if (typeof av === 'string' && typeof bv === 'string') return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          return sortAsc ? Number(av) - Number(bv) : Number(bv) - Number(av);
        });

        return (
          <Card key={group.group} className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
              <div className="font-semibold text-slate-900 text-sm">
                {GROUP_LABEL[group.group]} <span className="text-xs font-normal text-slate-500">(n={group.employeeCount})</span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-slate-600">
                <span>Work avg: <strong>{group.workingDays.avg}</strong> [{group.workingDays.min}..{group.workingDays.max}, spread {group.workingDays.spread}]</span>
                <span>Weekend rest avg: <strong>{group.weekendRestDays.avg}</strong></span>
                <span>Total covers: <strong>{group.totalCoversGiven}</strong></span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-white text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    {(
                      [
                        ['name', 'Employee'],
                        ['workingDays', 'Work Days'],
                        ['weeklyOffs', 'WO'],
                        ['weekendRestDays', 'Wknd Rest'],
                        ['sundaysWorked', 'Sun Work'],
                        ['holidaysWorked', 'PH Work'],
                        ['coversGiven', 'Covers'],
                        ['longestRun', 'Max Run'],
                      ] as const
                    ).map(([k, label]) => (
                      <th key={k} className="px-3 py-2">
                        <button onClick={() => toggleSort(k)} className="hover:text-slate-900 cursor-pointer">
                          {label} {sortKey === k ? (sortAsc ? '↑' : '↓') : ''}
                        </button>
                      </th>
                    ))}
                    <th className="px-3 py-2">Leave / CO</th>
                    <th className="px-3 py-2">Pref Hit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedEmps.map(e => {
                    const isWorkOutlier = wkStd > 0 && Math.abs(e.workingDays - group.workingDays.avg) > wkStd;
                    const barPct = Math.round((e.workingDays / maxWork) * 100);
                    return (
                      <tr key={e.employeeId} className="hover:bg-slate-50">
                        <td className="px-3 py-2">
                          <button
                            onClick={() => onSelectEmployee(e.employeeId)}
                            className="font-medium text-blue-700 hover:underline cursor-pointer"
                          >
                            {e.name}
                          </button>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span
                              title={isWorkOutlier ? `>1 std dev (${wkStd.toFixed(1)}) from group avg (${group.workingDays.avg})` : undefined}
                              className={`font-mono font-semibold ${isWorkOutlier ? 'rounded bg-amber-100 px-1 text-amber-900 ring-1 ring-amber-300' : ''}`}
                            >
                              {e.workingDays}
                            </span>
                            <div className="hidden h-2 w-20 overflow-hidden rounded-full bg-slate-100 sm:block">
                              <div className={`h-full ${isWorkOutlier ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${barPct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono">{e.weeklyOffs}</td>
                        <td className="px-3 py-2 font-mono">{e.weekendRestDays}</td>
                        <td className="px-3 py-2 font-mono">{e.sundaysWorked}</td>
                        <td className="px-3 py-2 font-mono">{e.holidaysWorked}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-teal-700">{e.coversGiven}</td>
                        <td className="px-3 py-2 font-mono">{e.longestRun}d</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{e.leaveDays}L / {e.compOffDays}CO</td>
                        <td className="px-3 py-2 font-mono">
                          {e.preferredOffRate === null ? '—' : `${Math.round(e.preferredOffRate * 100)}%`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
