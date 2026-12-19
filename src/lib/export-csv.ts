import { monthDates, type Employee } from '../engine';
import { statusShortCode, type ProcessCoverageRow, type RosterSnapshotData } from './roster-api';

/** Prevent CSV formula injection (=, +, -, @) and escape quotes safely. */
export function csvCell(raw: string | number | null | undefined): string {
  const s = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replaceAll('"', '""')}"`;
}

function downloadCsv(filename: string, headers: (string | number)[], rows: (string | number | null | undefined)[][]) {
  const csv = [headers.map(csvCell).join(','), ...rows.map(r => r.map(csvCell).join(','))].join('\r\n');
  // UTF-8 BOM so Microsoft Excel renders non-English names properly
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function baseFileName(snapshot: RosterSnapshotData, kind: string): string {
  const ts = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return `${kind}_${snapshot.month}_v${snapshot.version}_${snapshot.status.toLowerCase()}_${ts}.csv`;
}

export function exportRosterGridCsv(snapshot: RosterSnapshotData, employees: Employee[]) {
  const dates = monthDates(snapshot.month);
  const podById = new Map(snapshot.dataset.pods.map(p => [p.id, p.name]));
  const procById = new Map(snapshot.dataset.processes.map(p => [p.id, p]));
  const brandById = new Map(snapshot.dataset.brands.map(b => [b.id, b.name]));

  const headers = ['Employee', 'Pod', 'Brands', ...dates];
  const rows = employees.map(e => {
    const brands = [
      ...new Set(
        snapshot.dataset.assignments
          .filter(a => a.employeeId === e.id)
          .map(a => procById.get(a.processId))
          .filter(Boolean)
          .map(p => brandById.get(p!.brandId) ?? p!.brandId),
      ),
    ].join('; ');
    const dayVals = dates.map(d => statusShortCode(snapshot.roster.entries[e.id]?.[d]));
    return [e.name, podById.get(e.podId) ?? e.podId, brands, ...dayVals];
  });
  downloadCsv(baseFileName(snapshot, 'roster'), headers, rows);
}

export function exportCoverageCsv(snapshot: RosterSnapshotData, heatRows: ProcessCoverageRow[]) {
  const dates = monthDates(snapshot.month);
  const headers = ['Brand', 'Process', 'Calendar', 'Gaps', ...dates];
  const rows = heatRows.map(r => [
    r.brandName,
    r.processName,
    r.calendar,
    r.gapCount,
    ...r.days.map(d => (d.state === 'OFF' ? 'OFF' : `${d.have}/${d.required}`)),
  ]);
  downloadCsv(baseFileName(snapshot, 'coverage'), headers, rows);
}

export function exportIssuesCsv(snapshot: RosterSnapshotData) {
  const headers = ['Severity', 'Code', 'Date', 'Brand', 'Process', 'Message', 'TopSuggestion'];
  const rows = snapshot.issues.map(i => {
    const p = i.processId ? snapshot.coverageByProc.get(i.processId) : undefined;
    return [
      i.severity,
      i.code,
      i.date ?? '',
      p?.brandName ?? '',
      p?.processName ?? '',
      i.message,
      i.suggestions?.[0]?.label ?? '',
    ];
  });
  downloadCsv(baseFileName(snapshot, 'issues'), headers, rows);
}

export function exportFairnessCsv(snapshot: RosterSnapshotData) {
  const headers = [
    'Employee', 'Group', 'WorkingDays', 'WeeklyOffs', 'Leaves', 'CompOffs',
    'HolidayOffs', 'WeekendRest', 'SundaysWorked', 'HolidaysWorked',
    'CoversGiven', 'LongestRun', 'PreferredOffRate',
  ];
  const rows = snapshot.fairness.employees.map(e => [
    e.name, e.group, e.workingDays, e.weeklyOffs, e.leaveDays, e.compOffDays,
    e.holidayDays, e.weekendRestDays, e.sundaysWorked, e.holidaysWorked,
    e.coversGiven, e.longestRun, e.preferredOffRate === null ? '' : `${Math.round(e.preferredOffRate * 100)}%`,
  ]);
  downloadCsv(baseFileName(snapshot, 'fairness'), headers, rows);
}
