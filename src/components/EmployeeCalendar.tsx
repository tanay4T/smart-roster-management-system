import { DAY, dow, monthDates, type Status } from '../engine';
import { statusShortCode, type RosterSnapshotData } from '../lib/roster-api';
import { Badge, Card } from './ui';

const CELL_BG: Record<Status, string> = {
  WORK: 'bg-white border-slate-200',
  WEEKLY_OFF: 'bg-slate-100 border-slate-300',
  HOLIDAY: 'bg-blue-50 border-blue-300',
  LEAVE: 'bg-amber-50 border-amber-300',
  COMP_OFF: 'bg-purple-50 border-purple-300',
};

export function EmployeeCalendar({
  snapshot,
  employeeId,
  selectedCell,
  highlightedCell,
  onSelectCell,
}: {
  snapshot: RosterSnapshotData;
  employeeId: string;
  selectedCell: string | null;
  highlightedCell: string | null;
  onSelectCell: (empId: string, date: string) => void;
}) {
  const emp = snapshot.dataset.employees.find(e => e.id === employeeId);
  if (!emp) {
    return <Card className="p-6 text-sm text-slate-500">Select an employee to view their calendar.</Card>;
  }

  const stat = snapshot.fairness.employees.find(f => f.employeeId === employeeId);
  const dates = monthDates(snapshot.month);
  const firstDowOffset = (dow(dates[0]) + 6) % 7; // Mon=0..Sun=6
  const blanks = Array.from({ length: firstDowOffset }, (_, i) => i);
  const procById = new Map(snapshot.dataset.processes.map(p => [p.id, p]));
  const brandById = new Map(snapshot.dataset.brands.map(b => [b.id, b]));
  const weekdayHeaders = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  return (
    <div className="space-y-4">
      {/* Employee Fairness & Summary Card */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{emp.name}</h3>
            <p className="text-xs text-slate-500">
              {emp.fixedWeeklyOff !== undefined
                ? `Fixed off: ${DAY[emp.fixedWeeklyOff]}`
                : emp.preferredOff !== undefined
                ? `Prefers ${DAY[emp.preferredOff]} off`
                : 'Flexible weekly off'}
            </p>
          </div>
          {stat && (
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge tone="success">Work: {stat.workingDays}</Badge>
              <Badge tone="neutral">WO: {stat.weeklyOffs}</Badge>
              <Badge tone="info">PH Off: {stat.holidayDays}</Badge>
              <Badge tone="warning">Leave: {stat.leaveDays}</Badge>
              <Badge tone="info">CO: {stat.compOffDays}</Badge>
              <Badge tone="neutral">Covers: {stat.coversGiven}</Badge>
              <Badge tone="neutral">Longest Run: {stat.longestRun}d</Badge>
              {stat.preferredOffRate !== null && (
                <Badge tone="neutral">Pref Hit: {Math.round(stat.preferredOffRate * 100)}%</Badge>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Mon–Sun Month Calendar */}
      <Card className="p-4">
        <div className="grid grid-cols-7 gap-2 text-center text-xs font-semibold text-slate-500">
          {weekdayHeaders.map(w => (
            <div key={w} className="pb-1">
              {w}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-2">
          {blanks.map(b => (
            <div key={`blank-${b}`} className="h-24 rounded-md bg-slate-50/60" />
          ))}
          {dates.map(d => {
            const st = snapshot.roster.entries[employeeId]?.[d] ?? 'WORK';
            const given = snapshot.coversGivenByEmpDate.get(`${employeeId}|${d}`) ?? [];
            const holName = snapshot.holidayByDate.get(d);
            const cIssues = snapshot.issuesByEmpDate.get(`${employeeId}|${d}`) ?? [];
            const isSel = selectedCell === `emp:${employeeId}:${d}`;
            const isHi = highlightedCell === `emp:${employeeId}:${d}`;

            return (
              <button
                key={d}
                id={`cell-emp-${employeeId}-${d}`}
                type="button"
                onClick={() => onSelectCell(employeeId, d)}
                className={`flex h-24 flex-col justify-between rounded-md border p-2 text-left transition-shadow cursor-pointer ${CELL_BG[st]} ${
                  isSel ? 'ring-2 ring-slate-900' : ''
                } ${isHi ? 'animate-pulse ring-2 ring-red-600' : ''} ${
                  cIssues.some(i => i.severity === 'ERROR') ? 'border-red-500 ring-1 ring-red-400' : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-slate-800">{Number(d.slice(8))}</span>
                  <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                    {st === 'WORK' ? 'WORK' : statusShortCode(st)}
                  </span>
                </div>
                <div className="space-y-0.5 overflow-hidden">
                  {holName && <div className="truncate text-[10px] font-medium text-blue-800">{holName}</div>}
                  {given.length > 0 && (
                    <div className="truncate rounded bg-teal-100 px-1 text-[9px] font-semibold text-teal-900">
                      Cover: {given.map(cv => {
                        const p = procById.get(cv.processId);
                        return p ? `${brandById.get(p.brandId)?.name ?? p.brandId} ${p.name}` : cv.processId;
                      }).join(', ')}
                    </div>
                  )}
                  {cIssues.length > 0 && (
                    <div className="truncate text-[9px] font-semibold text-red-700">{cIssues.length} issue(s)</div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
