// =====================================================================
// Roster engine: pure TypeScript, no UI/DB dependencies.
// generateRoster() builds a draft; validate() is the single source of
// truth for "is this roster valid?" and is re-run after every edit.
// =====================================================================

// ---------- types ----------
export type CalendarType = 'ALL_365' | 'DAILY_EXCEPT_PH' | 'EXCEPT_SUN_PH';
export type Status = 'WORK' | 'WEEKLY_OFF' | 'HOLIDAY' | 'LEAVE' | 'COMP_OFF';
export interface Pod { id: string; name: string; leadId: string; active?: boolean }
export interface Employee {
  id: string; name: string; podId: string; isLead: boolean;
  preferredOff?: number; /* 0=Sun..6=Sat */
  fixedWeeklyOff?: number; /* 0=Sun..6=Sat pinned weekly-off day */
  active?: boolean;
}
export interface Brand { id: string; name: string; active?: boolean }
export interface Process {
  id: string; brandId: string; name: string;
  calendar: CalendarType;                       // OPERATING calendar (when the client needs coverage)
  minStaff: number;                             // default headcount needed on an operating day
  minStaffByWeekday?: Partial<Record<number, number>>; // e.g. {1: 2} = 2 people on Mondays
  active?: boolean;
}
export interface Assignment { employeeId: string; processId: string }
export interface Holiday { date: string; name: string }
export interface Leave { employeeId: string; date: string; type: 'PLANNED' | 'COMP_OFF' }
export interface Settings {
  weeklyOffs: number;            // rest days per week
  maxConsecutive: number;        // max consecutive working days
  leadsCountForCoverage: boolean;
  maxCoversPerDay: number;       // how many extra processes one person may cover on a day
  maxCoversPerWeek: number;      // how many extra covers one person may take per Mon-Sun week
  coverScope: 'POD' | 'ANY';     // who may be proposed as backup
  minDaysForQuota: number;       // partial weeks shorter than this skip the weekly-off rule
  soleOwnerWarnAt: number;       // warn when one person is sole worker on >= N processes in a day
  compOffPolicy: 'NONE' | 'MANUAL'; // how holiday comp-offs are managed
  compOffEarnOnHoliday: boolean; // whether working a public holiday earns a comp-off credit
  compOffExpiryDays: number;     // days until an earned comp-off credit expires
}
export interface CompOffCredit {
  id: string;
  employeeId: string;
  earnedDate: string;
  expiryDate: string;
  usedDate?: string;
  reason?: string;
}
export interface CompOffReconciliation {
  earnedThisMonth: CompOffCredit[];
  updatedLedger: CompOffCredit[];
  usedCredits: { employeeId: string; date: string; credit?: CompOffCredit; status: 'BACKED' | 'IN_ADVANCE' | 'UNBACKED' }[];
  expiringCredits: { credit: CompOffCredit; suggestedDays: string[] }[];
}
export interface Dataset {
  pods: Pod[]; employees: Employee[]; brands: Brand[]; processes: Process[];
  assignments: Assignment[]; holidays: Holiday[]; leaves: Leave[]; settings: Settings;
}
export interface Cover { employeeId: string; processId: string; date: string }
export interface Roster {
  month: string;                                  // 'YYYY-MM'
  entries: Record<string, Record<string, Status>>; // employeeId -> date -> status (EMPLOYEE schedule)
  covers: Cover[];                                 // one-day backup assignments
  notes: string[];
  meta?: { seed?: number; restartUsed?: number; runsCompleted?: number };
}
export type MonthHistory = Record<string, Record<string, Status>>; // last 6 days of previous month
export interface EngineOptions {
  autoCover?: boolean;
  history?: MonthHistory;
  rng?: () => number;
}
export interface RestartOptions extends Omit<EngineOptions, 'rng'> {
  seed?: number;
  restarts?: number;
  timeLimitMs?: number;
  creditLedger?: CompOffCredit[];
}
export interface RosterScore {
  hardErrors: number;
  coversUsed: number;
  maxCoverLoad: number;
  preferenceMisses: number;
  workingDaysSpread: number;
}
export interface BestRosterResult {
  roster: Roster;
  baseline: Roster;
  bestScore: RosterScore;
  baselineScore: RosterScore;
  seed: number;
  runsCompleted: number;
  restartUsed: number;
  improved: boolean;
}
export type RosterChange =
  | { id: string; type: 'LEAVE'; leave: Leave; reason?: string; droppedCovers?: Cover[]; createdAt?: string }
  | {
      id: string;
      type: 'MANUAL_EDIT';
      editKind?: 'SET_STATUS' | 'ADD_COVER' | 'REMOVE_COVER' | 'SWAP_OFF';
      employeeId: string;
      date?: string;
      status?: Status;
      cover?: Cover;
      swap?: { from: string; to: string };
      reason?: string;
      droppedCovers?: Cover[];
      createdAt?: string;
    }
  | { id: string; type: 'SUGGESTION'; suggestion: Suggestion; reason?: string; droppedCovers?: Cover[]; createdAt?: string };
export interface ManagedRoster {
  base: Roster;
  changes: RosterChange[];
}
export type ScheduleGroup = '7_DAY' | '6_DAY_EX_PH' | '6_DAY_EX_SUN_PH' | 'LEAD';
export interface EmployeeFairness {
  employeeId: string;
  name: string;
  podId: string;
  group: ScheduleGroup;
  workingDays: number;
  weeklyOffs: number;
  leaveDays: number;
  compOffDays: number;
  holidayDays: number;
  weekendRestDays: number;
  sundaysWorked: number;
  holidaysWorked: number;
  coversGiven: number;
  maxCoversInWeek: number;
  longestRun: number;
  preferredOffHits: number;
  preferredOffWeeks: number;
  preferredOffRate: number | null;
}
export interface MetricSpread {
  avg: number;
  min: number;
  max: number;
  spread: number;
}
export interface GroupFairnessSummary {
  group: ScheduleGroup;
  employeeCount: number;
  workingDays: MetricSpread;
  weekendRestDays: MetricSpread;
  maxCoversGiven: number;
  totalCoversGiven: number;
}
export interface FairnessReport {
  month: string;
  employees: EmployeeFairness[];
  byGroup: GroupFairnessSummary[];
  overall: {
    workingDays: MetricSpread;
    weekendRestDays: MetricSpread;
    maxCoversGiven: number;
    totalCoversGiven: number;
  };
}
export interface ValidateOptions {
  history?: MonthHistory;
  creditLedger?: CompOffCredit[];
  includeSuggestions?: boolean;
}
export interface Suggestion {
  id: string;
  type: 'SWAP_OFF' | 'COVER' | 'MANAGER'; label: string;
  apply?: { moves?: { employeeId: string; from: string; to: string }[]; covers?: Cover[] };
}
export interface Issue {
  id: string; severity: 'ERROR' | 'WARNING' | 'INFO'; code: string; message: string;
  date?: string; employeeId?: string; processId?: string; suggestions?: Suggestion[];
}

// ---------- dates ----------
const parse = (d: string) => new Date(d + 'T00:00:00Z');
export const dow = (d: string) => parse(d).getUTCDay();
export const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function addDays(d: string, n: number) { const x = parse(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
export function monthDates(month: string) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
export const weekStart = (d: string) => addDays(d, -((dow(d) + 6) % 7)); // weeks run Mon-Sun
function weeksOf(dates: string[]) {
  const m = new Map<string, string[]>();
  for (const d of dates) { const k = weekStart(d); if (!m.has(k)) m.set(k, []); m.get(k)!.push(d); }
  return m;
}
const satisfiesWeeklyOff = (s: Status) => s === 'WEEKLY_OFF' || s === 'LEAVE';

export function extractCarryInHistory(roster: Roster, days = 6): MonthHistory {
  const dates = monthDates(roster.month).slice(-days);
  const history: MonthHistory = {};
  for (const [empId, entries] of Object.entries(roster.entries)) {
    const slice: Record<string, Status> = {};
    for (const d of dates) if (entries[d]) slice[d] = entries[d];
    if (Object.keys(slice).length) history[empId] = slice;
  }
  return history;
}

function getCarryIn(history: MonthHistory | undefined, empId: string, month: string) {
  const firstDay = `${month}-01`;
  const firstWk = weekStart(firstDay);
  const empHist = history?.[empId];
  let carryRun = 0;
  for (let offset = 1; offset <= 6; offset++) {
    const d = addDays(firstDay, -offset);
    if (empHist?.[d] === 'WORK') carryRun++;
    else break;
  }
  const prevWeekDays: string[] = [];
  let prevWeekOffCount = 0;
  let lastOffDow: number | undefined;
  for (let offset = 6; offset >= 1; offset--) {
    const d = addDays(firstDay, -offset);
    const st = empHist?.[d];
    if (!st) continue;
    if (st === 'WEEKLY_OFF') lastOffDow = dow(d);
    if (weekStart(d) === firstWk) {
      prevWeekDays.push(d);
      if (satisfiesWeeklyOff(st)) prevWeekOffCount++;
    }
  }
  return { carryRun, prevWeekDays, prevWeekOffCount, lastOffDow };
}

// ---------- context / derived lookups ----------
export class Ctx {
  hol: Set<string>;
  activeEmployees: Employee[];
  activeProcesses: Process[];
  procById = new Map<string, Process>(); empById = new Map<string, Employee>(); brandById = new Map<string, Brand>();
  staffOf = new Map<string, string[]>();     // process -> coverage-eligible employees
  procsOf = new Map<string, Process[]>();    // employee -> processes
  brandStaff = new Map<string, Set<string>>(); // brand -> coverage-eligible employees
  leaveOf = new Map<string, Map<string, Leave['type']>>();
  constructor(public data: Dataset) {
    this.hol = new Set(data.holidays.map(h => h.date));
    data.brands.filter(b => b.active !== false).forEach(b => { this.brandById.set(b.id, b); this.brandStaff.set(b.id, new Set()); });
    this.activeProcesses = data.processes.filter(p => p.active !== false && this.brandById.has(p.brandId));
    this.activeEmployees = data.employees.filter(e => e.active !== false);
    this.activeProcesses.forEach(p => { this.procById.set(p.id, p); this.staffOf.set(p.id, []); });
    this.activeEmployees.forEach(e => { this.empById.set(e.id, e); this.procsOf.set(e.id, []); });
    for (const a of data.assignments) {
      const e = this.empById.get(a.employeeId), p = this.procById.get(a.processId);
      if (!e || !p) continue;
      if (e.isLead && !data.settings.leadsCountForCoverage) continue;
      this.staffOf.get(p.id)!.push(e.id); this.procsOf.get(e.id)!.push(p);
      this.brandStaff.get(p.brandId)?.add(e.id);
    }
    for (const l of data.leaves) {
      if (!this.leaveOf.has(l.employeeId)) this.leaveOf.set(l.employeeId, new Map());
      this.leaveOf.get(l.employeeId)!.set(l.date, l.type);
    }
  }
  /** Operating calendar: does the CLIENT need this process on this date? */
  operating(p: Process, d: string) {
    if (p.calendar === 'ALL_365') return true;
    if (this.hol.has(d)) return false;
    if (p.calendar === 'EXCEPT_SUN_PH') return dow(d) !== 0;
    return true;
  }
  /** Demand grid: headcount required for process p on date d. */
  required(p: Process, d: string) { return this.operating(p, d) ? (p.minStaffByWeekday?.[dow(d)] ?? p.minStaff) : 0; }
  /** Is the employee needed on this day (any of their processes operating)? */
  needed(empId: string, d: string) {
    const ps = this.procsOf.get(empId)!;
    if (!ps.length) return !this.hol.has(d) && dow(d) !== 0; // managers: Mon-Sat, closed on PH
    return ps.some(p => this.required(p, d) > 0);
  }
  label(p: Process) { return `${this.brandById.get(p.brandId)?.name} · ${p.name}`; }
  name(id: string) { return this.empById.get(id)?.name ?? id; }
}

export function working(c: Ctx, r: Roster, pid: string, d: string) {
  let n = 0;
  for (const e of c.staffOf.get(pid)!) if (r.entries[e]?.[d] === 'WORK') n++;
  for (const cv of r.covers) if (cv.processId === pid && cv.date === d && r.entries[cv.employeeId]?.[d] === 'WORK') n++;
  return n;
}

// ---------- backup candidates ----------
function coverCandidates(c: Ctx, r: Roster, p: Process, d: string, pending: Cover[], banned: string[], weekCapRelax = 0, rng?: () => number): string[] {
  const s = c.data.settings;
  const wk = weekStart(d);
  const weekCap = s.maxCoversPerWeek + weekCapRelax;
  const brandEmps = c.brandStaff.get(p.brandId) ?? new Set<string>();
  const pods = new Set([...brandEmps].map(id => c.empById.get(id)!.podId));
  const monthTotal = new Map<string, number>();
  const weekTotal = new Map<string, number>();
  const dayTotal = new Map<string, number>();
  for (const cv of r.covers) {
    monthTotal.set(cv.employeeId, (monthTotal.get(cv.employeeId) || 0) + 1);
    if (weekStart(cv.date) === wk) weekTotal.set(cv.employeeId, (weekTotal.get(cv.employeeId) || 0) + 1);
    if (cv.date === d) dayTotal.set(cv.employeeId, (dayTotal.get(cv.employeeId) || 0) + 1);
  }
  for (const cv of pending) {
    monthTotal.set(cv.employeeId, (monthTotal.get(cv.employeeId) || 0) + 1);
    if (weekStart(cv.date) === wk) weekTotal.set(cv.employeeId, (weekTotal.get(cv.employeeId) || 0) + 1);
    dayTotal.set(cv.employeeId, (dayTotal.get(cv.employeeId) || 0) + 1);
  }
  const out: { id: string; rank: number; tie: number }[] = [];
  for (const e of c.activeEmployees) {
    if (e.isLead && !s.leadsCountForCoverage) continue;
    if (r.entries[e.id]?.[d] !== 'WORK') continue;
    if (c.staffOf.get(p.id)!.includes(e.id) || banned.includes(e.id)) continue;
    const today = dayTotal.get(e.id) || 0;
    if (today >= s.maxCoversPerDay) continue;
    const wkCount = weekTotal.get(e.id) || 0;
    if (wkCount >= weekCap) continue;
    const sameBrand = brandEmps.has(e.id), samePod = pods.has(e.podId);
    if (s.coverScope === 'POD' && !sameBrand && !samePod) continue;
    const load = c.procsOf.get(e.id)!.filter(x => c.required(x, d) > 0).length;
    const mCount = monthTotal.get(e.id) || 0;
    out.push({
      id: e.id,
      rank: (sameBrand ? 0 : samePod ? 1 : 2) * 1_000_000 + wkCount * 10_000 + mCount * 100 + load,
      tie: rng ? rng() : 0,
    });
  }
  return out.sort((a, b) => (a.rank - b.rank) || (a.tie - b.tie)).map(x => x.id);
}

/** Can `empId` take d off without breaking coverage? Returns needed covers (if allowed) or null. */
function planOff(c: Ctx, r: Roster, empId: string, d: string, allowCover: boolean, weekCapRelax = 0, rng?: () => number) {
  const picks: Cover[] = []; let minSlack = 2;
  for (const p of c.procsOf.get(empId)!) {
    const req = c.required(p, d); if (!req) continue;
    let have = working(c, r, p.id, d) - 1;
    while (have < req) {
      if (!allowCover) return null;
      const cand = coverCandidates(c, r, p, d, picks, [empId], weekCapRelax, rng)[0];
      if (!cand) return null;
      picks.push({ employeeId: cand, processId: p.id, date: d }); have++;
    }
    minSlack = Math.min(minSlack, have - req);
  }
  return { covers: picks, minSlack };
}

// ---------- generator ----------
export function generateRoster(data: Dataset, month: string, opts: EngineOptions = {}): Roster {
  const autoCover = opts.autoCover ?? true;
  const c = new Ctx(data), s = data.settings, dates = monthDates(month);
  const r: Roster = { month, entries: {}, covers: [], notes: [] };

  // 1) Fixed layer: leaves/comp-offs, closed days (holiday / Sunday-off) and everything else = WORK.
  for (const e of c.activeEmployees) {
    r.entries[e.id] = {};
    for (const d of dates) {
      const lv = c.leaveOf.get(e.id)?.get(d);
      r.entries[e.id][d] = lv ? (lv === 'COMP_OFF' ? 'COMP_OFF' : 'LEAVE')
        : c.needed(e.id, d) ? 'WORK' : (c.hol.has(d) ? 'HOLIDAY' : 'WEEKLY_OFF');
    }
  }

  // 2) Weekly-off layer: tightest employees (fewest spare people) are placed first.
  const tight = (id: string) => Math.min(...c.procsOf.get(id)!.map(p =>
    c.staffOf.get(p.id)!.length - Math.max(0, ...dates.map(d => c.required(p, d)))));
  const empTie = new Map<string, number>();
  for (const e of c.activeEmployees) empTie.set(e.id, opts.rng ? opts.rng() : 0);
  const order = c.activeEmployees
    .filter(e => c.procsOf.get(e.id)!.length)
    .sort((a, b) => (tight(a.id) - tight(b.id)) || (empTie.get(a.id)! - empTie.get(b.id)!));
  const lastDow = new Map<string, number>();
  const firstWk = weekStart(dates[0]);
  for (const e of order) {
    const ci = getCarryIn(opts.history, e.id, month);
    if (ci.lastOffDow !== undefined) lastDow.set(e.id, ci.lastOffDow);
  }

  const commitCovers = (covers: Cover[], ownerName: string) => {
    for (const cv of covers) {
      r.covers.push(cv);
      r.notes.push(`Auto-cover: ${c.name(cv.employeeId)} covers ${c.label(c.procById.get(cv.processId)!)} on ${cv.date} while ${ownerName} is off.`);
      const wk = weekStart(cv.date);
      const wkCount = r.covers.filter(x => x.employeeId === cv.employeeId && weekStart(x.date) === wk).length;
      if (wkCount > s.maxCoversPerWeek) {
        r.notes.push(`Cover cap relaxed for ${c.name(cv.employeeId)} (${cv.employeeId}) in week of ${wk}: ${wkCount} covers (cap ${s.maxCoversPerWeek}) to cover ${c.label(c.procById.get(cv.processId)!)} on ${cv.date}.`);
      }
    }
  };

  // 2a) Pinned fixed weekly-off days placed BEFORE flexible weekly offs (never silently dropped)
  for (const [wk, days] of weeksOf(dates)) {
    for (const e of order) {
      if (e.fixedWeeklyOff === undefined) continue;
      const ci = wk === firstWk ? getCarryIn(opts.history, e.id, month) : null;
      const totalDays = days.length + (ci ? ci.prevWeekDays.length : 0);
      if (totalDays < s.minDaysForQuota) continue;
      const pinnedDay = days.find(d => dow(d) === e.fixedWeeklyOff);
      if (!pinnedDay || r.entries[e.id][pinnedDay] !== 'WORK') continue;
      let chosen: { covers: Cover[] } | null = null;
      for (const relax of autoCover ? [0, 1] : [0]) {
        const plan = planOff(c, r, e.id, pinnedDay, autoCover, relax, opts.rng);
        if (plan) { chosen = { covers: plan.covers }; break; }
      }
      r.entries[e.id][pinnedDay] = 'WEEKLY_OFF';
      lastDow.set(e.id, e.fixedWeeklyOff);
      if (chosen) {
        commitCovers(chosen.covers, e.name);
      } else {
        r.notes.push(`Pinned weekly off on ${DAY[e.fixedWeeklyOff]} (${pinnedDay}) for ${e.name} leaves a coverage gap; needs manager review.`);
      }
    }
  }

  for (const [wk, days] of weeksOf(dates)) {
    for (const e of order) {
      const ci = wk === firstWk ? getCarryIn(opts.history, e.id, month) : null;
      const totalDays = days.length + (ci ? ci.prevWeekDays.length : 0);
      if (totalDays < s.minDaysForQuota) continue;
      const prevRest = ci ? ci.prevWeekOffCount : 0;
      let need = s.weeklyOffs - (prevRest + days.filter(d => satisfiesWeeklyOff(r.entries[e.id][d])).length);
      while (need > 0) {
        let best: { d: string; score: number; covers: Cover[] } | null = null;
        for (const relax of autoCover ? [0, 1] : [0]) {
          for (const d of days) {
            if (r.entries[e.id][d] !== 'WORK') continue;
            if (r.covers.some(cv => cv.employeeId === e.id && cv.date === d)) continue; // already promised as backup
            const plan = planOff(c, r, e.id, d, autoCover, relax, opts.rng);
            if (!plan) continue;
            const jitter = opts.rng ? (opts.rng() - 0.5) * 0.5 : 0;
            const score = -plan.covers.length * 10 + plan.minSlack
              + (e.preferredOff === dow(d) ? 2 : 0) + (lastDow.get(e.id) === dow(d) ? 3 : 0) + jitter;
            if (!best || score > best.score) best = { d, score, covers: plan.covers };
          }
          if (best) break;
        }
        if (!best) { r.notes.push(`Could not place weekly off for ${e.name} in week of ${days[0]}; needs manager decision.`); break; }
        r.entries[e.id][best.d] = 'WEEKLY_OFF'; lastDow.set(e.id, dow(best.d));
        commitCovers(best.covers, e.name);
        need--;
      }
    }
  }

  // 3) Repair pass: partial weeks or month-boundary carry-in can leave runs > maxConsecutive. Add one extra
  //    rest day near the middle of the run (prefer a day that needs no backup).
  for (const e of order) {
    const carryRun = getCarryIn(opts.history, e.id, month).carryRun;
    for (let guard = 0; guard < 10; guard++) {
      let i = 0, fix: { d: string; score: number; covers: Cover[] } | null = null, found = false;
      while (i < dates.length) {
        if (r.entries[e.id][dates[i]] !== 'WORK') { i++; continue; }
        let j = i; while (j < dates.length && r.entries[e.id][dates[j]] === 'WORK') j++;
        const carry = i === 0 ? carryRun : 0;
        const L = carry + (j - i);
        if (L > s.maxConsecutive) {
          found = true;
          for (const relax of autoCover ? [0, 1] : [0]) {
            for (let k = 0; k < j - i; k++) {
              const d = dates[i + k];
              if (r.covers.some(cv => cv.employeeId === e.id && cv.date === d)) continue;
              const plan = planOff(c, r, e.id, d, autoCover, relax, opts.rng); if (!plan) continue;
              const pos = carry + k;
              const jitter = opts.rng ? (opts.rng() - 0.5) * 0.5 : 0;
              const score = -plan.covers.length * 10 - Math.max(pos, L - pos - 1) + jitter;
              if (!fix || score > fix.score) fix = { d, score, covers: plan.covers };
            }
            if (fix) break;
          }
          break;
        }
        i = j;
      }
      if (!found) break;
      if (!fix) { r.notes.push(`Could not break a >${s.maxConsecutive}-day working run for ${e.name}; needs manager decision.`); break; }
      r.entries[e.id][fix.d] = 'WEEKLY_OFF';
      r.notes.push(`Extra rest day for ${e.name} on ${fix.d} to respect max ${s.maxConsecutive} consecutive days.`);
      commitCovers(fix.covers, e.name);
    }
  }
  return r;
}

// ---------- comp-off credit ledger ----------
export function suggestSafeCompOffDays(data: Dataset, r: Roster, employeeId: string, afterDate: string, expiryDate: string): string[] {
  const c = new Ctx(data);
  const dates = monthDates(r.month);
  const noCover: string[] = [];
  const withCover: string[] = [];
  for (const d of dates) {
    if (d <= afterDate || d > expiryDate) continue;
    if (r.entries[employeeId]?.[d] !== 'WORK') continue;
    if (r.covers.some(cv => cv.employeeId === employeeId && cv.date === d)) continue;
    const p0 = planOff(c, r, employeeId, d, false);
    if (p0) { noCover.push(d); continue; }
    const p1 = planOff(c, r, employeeId, d, true);
    if (p1) withCover.push(d);
  }
  return [...noCover, ...withCover];
}

export function reconcileCompOffCredits(data: Dataset, r: Roster, ledger: CompOffCredit[] = []): CompOffReconciliation {
  const c = new Ctx(data), s = data.settings, dates = monthDates(r.month);
  const monthStart = dates[0], monthEnd = dates[dates.length - 1];
  const holName = new Map(data.holidays.map(h => [h.date, h.name]));

  // Clone ledger and clear any prior usage recorded inside this month so re-validation is idempotent
  const updatedLedger: CompOffCredit[] = ledger.map(cr => ({
    ...cr,
    usedDate: cr.usedDate && cr.usedDate >= monthStart && cr.usedDate <= monthEnd ? undefined : cr.usedDate,
  }));

  const earnedThisMonth: CompOffCredit[] = [];
  if (s.compOffPolicy !== 'NONE' && s.compOffEarnOnHoliday) {
    for (const e of data.employees) {
      for (const d of dates) {
        if (!c.hol.has(d) || r.entries[e.id]?.[d] !== 'WORK') continue;
        const already = updatedLedger.some(cr => cr.employeeId === e.id && cr.earnedDate === d);
        const credit: CompOffCredit = {
          id: `credit:${e.id}:${d}`,
          employeeId: e.id,
          earnedDate: d,
          expiryDate: addDays(d, s.compOffExpiryDays),
          reason: holName.get(d) ?? 'Public Holiday',
        };
        earnedThisMonth.push(credit);
        if (!already) updatedLedger.push(credit);
      }
    }
  }

  // Match COMP_OFF days in this month against available credits (oldest earnedDate first)
  const usedCredits: CompOffReconciliation['usedCredits'] = [];
  const byEmp = new Map<string, CompOffCredit[]>();
  for (const cr of updatedLedger) {
    if (!byEmp.has(cr.employeeId)) byEmp.set(cr.employeeId, []);
    byEmp.get(cr.employeeId)!.push(cr);
  }
  for (const list of byEmp.values()) list.sort((a, b) => a.earnedDate.localeCompare(b.earnedDate));

  for (const e of data.employees) {
    const credits = byEmp.get(e.id) ?? [];
    for (const d of dates) {
      if (r.entries[e.id]?.[d] !== 'COMP_OFF') continue;
      const backed = credits.find(cr => !cr.usedDate && cr.earnedDate <= d && d <= cr.expiryDate);
      if (backed) {
        backed.usedDate = d;
        usedCredits.push({ employeeId: e.id, date: d, credit: backed, status: 'BACKED' });
        continue;
      }
      const advance = credits.find(cr => !cr.usedDate && cr.earnedDate > d && d <= cr.expiryDate);
      if (advance) {
        advance.usedDate = d;
        usedCredits.push({ employeeId: e.id, date: d, credit: advance, status: 'IN_ADVANCE' });
        continue;
      }
      usedCredits.push({ employeeId: e.id, date: d, status: 'UNBACKED' });
    }
  }

  const expiringCutoff = addDays(monthEnd, 7);
  const expiringCredits: CompOffReconciliation['expiringCredits'] = [];
  for (const cr of updatedLedger) {
    if (cr.usedDate) continue;
    if (cr.expiryDate >= monthStart && cr.expiryDate <= expiringCutoff) {
      expiringCredits.push({
        credit: cr,
        suggestedDays: suggestSafeCompOffDays(data, r, cr.employeeId, cr.earnedDate, cr.expiryDate),
      });
    }
  }

  return { earnedThisMonth, updatedLedger, usedCredits, expiringCredits };
}

// ---------- validator ----------
export function validate(data: Dataset, r: Roster, opts: ValidateOptions = {}): Issue[] {
  const c = new Ctx(data), s = data.settings, dates = monthDates(r.month), issues: Issue[] = [];
  const weeks = weeksOf(dates);
  const firstWk = weekStart(dates[0]);

  if (!opts.history) {
    issues.push({
      id: `NO_PREV_HISTORY:${r.month}`, severity: 'INFO', code: 'NO_PREV_HISTORY',
      message: 'No previous month roster provided; cross-month consecutive-day and first-week checks assumed OK.',
    });
  }

  // A) Structural: can this process EVER be covered with its headcount?
  for (const p of c.activeProcesses) {
    const staff = c.staffOf.get(p.id)!;
    let worst = 0;
    for (const [, days] of weeks) if (days.length === 7) worst = Math.max(worst, days.reduce((a, d) => a + c.required(p, d), 0));
    if (worst > 0 && staff.length === 0)
      issues.push({ id: `NO_STAFF:${p.id}`, severity: 'ERROR', code: 'NO_STAFF', processId: p.id, message: `${c.label(p)} needs coverage but has no assigned employee.` });
    else if (worst > staff.length * (7 - s.weeklyOffs))
      issues.push({ id: `STRUCTURAL:${p.id}`, severity: 'WARNING', code: 'STRUCTURAL', processId: p.id,
        message: `${c.label(p)} needs ${worst} person-days/week but ${staff.length} assigned employee(s) can give only ${staff.length * (7 - s.weeklyOffs)} after weekly offs. Needs a dedicated backup, an extra hire or a comp-off plan.` });
  }

  // B) Coverage per process per day (the core check)
  for (const d of dates) for (const p of c.activeProcesses) {
    const req = c.required(p, d); if (!req) continue;
    const have = working(c, r, p.id, d); if (have >= req) continue;
    const staff = c.staffOf.get(p.id)!;
    const away = staff.filter(e => r.entries[e]?.[d] !== 'WORK').map(e => `${c.name(e)} (${r.entries[e]?.[d]})`);
    const pinnedCause = staff
      .map(eid => c.empById.get(eid)!)
      .filter(e => e.fixedWeeklyOff === dow(d) && r.entries[e.id]?.[d] === 'WEEKLY_OFF');
    const pinPrefix = pinnedCause.length
      ? `${DAY[dow(d)]} is pinned off for ${pinnedCause.map(e => e.name).join(', ')}, but ${c.label(p)} needs coverage that day. `
      : '';
    issues.push({
      id: `COVERAGE_GAP:${p.id}:${d}`, severity: 'ERROR', code: 'COVERAGE_GAP', processId: p.id, date: d,
      message: pinPrefix + `${c.label(p)} needs ${req} on ${d} (${DAY[dow(d)]}) but only ${have} working. ` +
        (staff.length ? `Unavailable: ${away.join(', ')}.` : 'No employee is assigned.'),
      suggestions: opts.includeSuggestions === false ? undefined : suggestFixes(data, r, p.id, d),
    });
  }

  // C) Employee-level rules
  for (const l of data.leaves) if (c.empById.has(l.employeeId) && r.entries[l.employeeId]?.[l.date] === 'WORK')
    issues.push({ id: `WORK_ON_LEAVE:${l.employeeId}:${l.date}`, severity: 'ERROR', code: 'WORK_ON_LEAVE', employeeId: l.employeeId, date: l.date,
      message: `${c.name(l.employeeId)} is marked WORK on ${l.date} but has approved ${l.type}.` });

  for (const e of c.activeEmployees) {
    const ci = getCarryIn(opts.history, e.id, r.month);
    for (const [wk, days] of weeks) {
      const isFirst = wk === firstWk;
      const totalDays = days.length + (isFirst ? ci.prevWeekDays.length : 0);
      if (totalDays < s.minDaysForQuota) continue;
      const rest = (isFirst ? ci.prevWeekOffCount : 0) + days.filter(d => satisfiesWeeklyOff(r.entries[e.id][d])).length;
      if (rest < s.weeklyOffs)
        issues.push({ id: `NO_WEEKLY_OFF:${e.id}:${days[0]}`, severity: 'ERROR', code: 'NO_WEEKLY_OFF', employeeId: e.id, date: days[0],
          message: `${e.name} has ${rest} rest day(s) in the week of ${wk} (needs ${s.weeklyOffs}).` });
    }
    let run = ci.carryRun, flagged = false;
    for (const d of dates) {
      if (r.entries[e.id][d] === 'WORK') { run++; if (run > s.maxConsecutive && !flagged) { flagged = true;
        issues.push({ id: `MAX_CONSECUTIVE:${e.id}:${d}`, severity: 'ERROR', code: 'MAX_CONSECUTIVE', employeeId: e.id, date: d,
          message: `${e.name} works more than ${s.maxConsecutive} consecutive days (reaches ${run} on ${d}).` }); } }
      else { run = 0; flagged = false; }
    }
    // sole-owner overload (warning)
    let heavy = 0;
    for (const d of dates) if (r.entries[e.id][d] === 'WORK') {
      const sole = c.procsOf.get(e.id)!.filter(p => c.required(p, d) > 0 && working(c, r, p.id, d) === 1).length;
      if (sole >= s.soleOwnerWarnAt) heavy++;
    }
    if (heavy) issues.push({ id: `OVERLOAD:${e.id}`, severity: 'WARNING', code: 'OVERLOAD', employeeId: e.id,
      message: `${e.name} is the only person on ${s.soleOwnerWarnAt}+ processes on ${heavy} day(s).` });
    // preference (soft)
    if (e.preferredOff !== undefined) {
      let full = 0, hit = 0;
      for (const [wk, days] of weeks) {
        const totalDays = days.length + (wk === firstWk ? ci.prevWeekDays.length : 0);
        if (totalDays < s.minDaysForQuota) continue;
        full++;
        const hitCur = days.some(d => dow(d) === e.preferredOff && satisfiesWeeklyOff(r.entries[e.id][d]));
        const hitPrev = wk === firstWk && ci.prevWeekDays.some(d => dow(d) === e.preferredOff && satisfiesWeeklyOff(opts.history![e.id][d]));
        if (hitCur || hitPrev) hit++;
      }
      if (full && hit < full) issues.push({ id: `PREFERENCE:${e.id}`, severity: 'WARNING', code: 'PREFERENCE', employeeId: e.id,
        message: `${e.name} prefers ${DAY[e.preferredOff]} off: honoured in ${hit}/${full} weeks (coverage takes priority).` });
    }
  }

  // D) Backup covers must be valid and within daily/weekly caps
  const coverByWeek = new Map<string, { employeeId: string; week: string; count: number }>();
  const coverByDay = new Map<string, { employeeId: string; date: string; count: number }>();
  for (const cv of r.covers) {
    const p = c.procById.get(cv.processId)!;
    if (r.entries[cv.employeeId]?.[cv.date] !== 'WORK')
      issues.push({ id: `COVER_INVALID:${cv.employeeId}:${cv.processId}:${cv.date}`, severity: 'ERROR', code: 'COVER_INVALID', employeeId: cv.employeeId, processId: cv.processId, date: cv.date,
        message: `${c.name(cv.employeeId)} is booked to cover ${c.label(p)} on ${cv.date} but is not working that day.` });
    else issues.push({ id: `COVER_USED:${cv.employeeId}:${cv.processId}:${cv.date}`, severity: 'INFO', code: 'COVER_USED', employeeId: cv.employeeId, processId: cv.processId, date: cv.date,
      message: `${c.name(cv.employeeId)} covers ${c.label(p)} on ${cv.date}. Review and approve.` });
    const wk = weekStart(cv.date);
    const wkKey = `${cv.employeeId}\0${wk}`;
    const prevW = coverByWeek.get(wkKey);
    coverByWeek.set(wkKey, { employeeId: cv.employeeId, week: wk, count: (prevW?.count ?? 0) + 1 });
    const dayKey = `${cv.employeeId}\0${cv.date}`;
    const prevD = coverByDay.get(dayKey);
    coverByDay.set(dayKey, { employeeId: cv.employeeId, date: cv.date, count: (prevD?.count ?? 0) + 1 });
  }
  for (const { employeeId: empId, week: wk, count } of coverByWeek.values()) {
    if (count <= s.maxCoversPerWeek) continue;
    issues.push({
      id: `COVER_CAP_EXCEEDED:${empId}:${wk}`, severity: 'WARNING', code: 'COVER_CAP_EXCEEDED',
      employeeId: empId, date: wk,
      message: `${c.name(empId)} has ${count} cover bookings in week of ${wk} (weekly cap: ${s.maxCoversPerWeek}).`,
    });
  }
  for (const { employeeId: empId, date: d, count } of coverByDay.values()) {
    if (count <= s.maxCoversPerDay) continue;
    issues.push({
      id: `COVER_DAY_CAP_EXCEEDED:${empId}:${d}`, severity: 'WARNING', code: 'COVER_DAY_CAP_EXCEEDED',
      employeeId: empId, date: d,
      message: `${c.name(empId)} has ${count} cover bookings on ${d} (daily cap: ${s.maxCoversPerDay}).`,
    });
  }
  // E) Comp-off credit ledger validation
  if (!opts.creditLedger) {
    const hasCompOff = data.employees.some(e => dates.some(d => r.entries[e.id]?.[d] === 'COMP_OFF'));
    if (hasCompOff) {
      issues.push({
        id: `COMP_OFF_LEDGER_MISSING:${r.month}`, severity: 'INFO', code: 'COMP_OFF_LEDGER_MISSING',
        message: 'Comp-off credit ledger not provided; credit balance unknown.',
      });
    }
  } else {
    const rec = reconcileCompOffCredits(data, r, opts.creditLedger);
    for (const u of rec.usedCredits) {
      if (u.status === 'UNBACKED') {
        issues.push({
          id: `COMP_OFF_UNBACKED:${u.employeeId}:${u.date}`, severity: 'WARNING', code: 'COMP_OFF_UNBACKED',
          employeeId: u.employeeId, date: u.date,
          message: `${c.name(u.employeeId)} has COMP_OFF on ${u.date} with no active comp-off credit.`,
        });
      } else if (u.status === 'IN_ADVANCE' && u.credit) {
        issues.push({
          id: `COMP_OFF_IN_ADVANCE:${u.employeeId}:${u.date}`, severity: 'WARNING', code: 'COMP_OFF_IN_ADVANCE',
          employeeId: u.employeeId, date: u.date,
          message: `${c.name(u.employeeId)} takes COMP_OFF on ${u.date} before credit earned on ${u.credit.earnedDate} (advance approval).`,
        });
      }
    }
    for (const exp of rec.expiringCredits) {
      const hint = exp.suggestedDays.length ? ` Earliest safe day: ${exp.suggestedDays[0]}.` : '';
      issues.push({
        id: `COMP_OFF_EXPIRING:${exp.credit.employeeId}:${exp.credit.earnedDate}`, severity: 'INFO', code: 'COMP_OFF_EXPIRING',
        employeeId: exp.credit.employeeId, date: exp.credit.expiryDate,
        message: `${c.name(exp.credit.employeeId)} has an unused comp-off credit from ${exp.credit.earnedDate} expiring on ${exp.credit.expiryDate}.${hint}`,
      });
    }
  }

  const rank = { ERROR: 0, WARNING: 1, INFO: 2 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.date ?? '').localeCompare(b.date ?? ''));
}

// ---------- suggestions & change handling ----------
export function suggestFixes(data: Dataset, r: Roster, processId: string, date: string): Suggestion[] {
  const c = new Ctx(data), p = c.procById.get(processId)!, out: Suggestion[] = [];
  const week = monthDates(r.month).filter(d => weekStart(d) === weekStart(date));
  // 1) Swap: someone assigned to p is on weekly off today; move that off to another day this week.
  for (const eid of c.staffOf.get(processId)!) {
    if (r.entries[eid]?.[date] !== 'WEEKLY_OFF' || !c.needed(eid, date)) continue;
    for (const d2 of week) {
      if (d2 === date || r.entries[eid][d2] !== 'WORK' || r.covers.some(cv => cv.employeeId === eid && cv.date === d2)) continue;
      const t = structuredClone(r); t.entries[eid][date] = 'WORK';
      if (planOff(c, t, eid, d2, false)) {
        out.push({ id: `SWAP_OFF:${processId}:${date}:${eid}:${d2}`, type: 'SWAP_OFF', label: `Move ${c.name(eid)}'s weekly off from ${date} to ${d2}`, apply: { moves: [{ employeeId: eid, from: date, to: d2 }] } });
        break;
      }
    }
  }
  // 2) Backup resource: same brand first, then same pod, least-used first (preferring within weekly cap).
  let cands = coverCandidates(c, r, p, date, [], [], 0);
  if (!cands.length) cands = coverCandidates(c, r, p, date, [], [], 1);
  for (const id of cands.slice(0, 3)) {
    const e = c.empById.get(id)!;
    out.push({ id: `COVER:${processId}:${date}:${id}`, type: 'COVER', label: `Assign ${e.name} (${e.podId}) to cover ${c.label(p)} on ${date}`, apply: { covers: [{ employeeId: id, processId, date }] } });
  }
  // 3) Nothing safe: escalate to a human.
  if (!out.length) out.push({ id: `MANAGER:${processId}:${date}`, type: 'MANAGER', label: 'No safe automatic fix. Approve overtime/comp-off, borrow from another pod, or relax the minimum for this day.' });
  return out;
}

export function applySuggestion(r: Roster, sg: Suggestion): Roster {
  const t = structuredClone(r);
  for (const m of sg.apply?.moves ?? []) { t.entries[m.employeeId][m.from] = 'WORK'; t.entries[m.employeeId][m.to] = 'WEEKLY_OFF'; }
  for (const cv of sg.apply?.covers ?? []) t.covers.push(cv);
  return t;
}

/** A change after generation: patch ONE cell, keep everything else, re-validate, return what is new. */
export function addLeave(data: Dataset, r: Roster, leave: Leave, opts: ValidateOptions = {}) {
  const data2: Dataset = { ...data, leaves: [...data.leaves, leave] };
  const r2 = structuredClone(r);
  if (r2.entries[leave.employeeId][leave.date] !== 'HOLIDAY') r2.entries[leave.employeeId][leave.date] = leave.type === 'COMP_OFF' ? 'COMP_OFF' : 'LEAVE';
  const dropped = r2.covers.filter(cv => cv.employeeId === leave.employeeId && cv.date === leave.date);
  r2.covers = r2.covers.filter(cv => !(cv.employeeId === leave.employeeId && cv.date === leave.date));
  const before = validate(data, r, opts), after = validate(data2, r2, opts);
  return { data: data2, roster: r2, droppedCovers: dropped, newIssues: after.filter(i => !before.some(b => b.id === i.id)) };
}

// ---------- fairness stats ----------
function metricSpread(values: number[]): MetricSpread {
  if (!values.length) return { avg: 0, min: 0, max: 0, spread: 0 };
  const min = Math.min(...values), max = Math.max(...values);
  const avg = Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100;
  return { avg, min, max, spread: max - min };
}

function scheduleGroupOf(c: Ctx, e: Employee): ScheduleGroup {
  const procs = c.procsOf.get(e.id) ?? [];
  if ((e.isLead && !c.data.settings.leadsCountForCoverage) || !procs.length) return 'LEAD';
  if (procs.some(p => p.calendar === 'ALL_365')) return '7_DAY';
  if (procs.some(p => p.calendar === 'DAILY_EXCEPT_PH')) return '6_DAY_EX_PH';
  return '6_DAY_EX_SUN_PH';
}

export function computeFairnessStats(data: Dataset, r: Roster, opts: ValidateOptions = {}): FairnessReport {
  const c = new Ctx(data), s = data.settings, dates = monthDates(r.month);
  const weeks = weeksOf(dates), firstWk = weekStart(dates[0]);

  const employees: EmployeeFairness[] = data.employees.map(e => {
    const ci = getCarryIn(opts.history, e.id, r.month);
    let workingDays = 0, weeklyOffs = 0, leaveDays = 0, compOffDays = 0, holidayDays = 0;
    let weekendRestDays = 0, sundaysWorked = 0, holidaysWorked = 0;
    let run = ci.carryRun, longestRun = 0;

    for (const d of dates) {
      const st = r.entries[e.id]?.[d] ?? 'WORK';
      const dayOfWeek = dow(d);
      if (st === 'WORK') {
        workingDays++;
        run++;
        if (run > longestRun) longestRun = run;
        if (dayOfWeek === 0) sundaysWorked++;
        if (c.hol.has(d)) holidaysWorked++;
      } else {
        run = 0;
        if (st === 'WEEKLY_OFF') weeklyOffs++;
        else if (st === 'LEAVE') leaveDays++;
        else if (st === 'COMP_OFF') compOffDays++;
        else if (st === 'HOLIDAY') holidayDays++;
        if (dayOfWeek === 0 || dayOfWeek === 6) weekendRestDays++;
      }
    }

    const empCovers = r.covers.filter(cv => cv.employeeId === e.id);
    const byWeek = new Map<string, number>();
    for (const cv of empCovers) {
      const wk = weekStart(cv.date);
      byWeek.set(wk, (byWeek.get(wk) || 0) + 1);
    }
    const maxCoversInWeek = byWeek.size ? Math.max(...byWeek.values()) : 0;

    let preferredOffHits = 0, preferredOffWeeks = 0;
    if (e.preferredOff !== undefined) {
      for (const [wk, days] of weeks) {
        const totalDays = days.length + (wk === firstWk ? ci.prevWeekDays.length : 0);
        if (totalDays < s.minDaysForQuota) continue;
        preferredOffWeeks++;
        const hitCurrent = days.some(d => dow(d) === e.preferredOff && satisfiesWeeklyOff(r.entries[e.id]?.[d]));
        const hitPrev = wk === firstWk && ci.prevWeekDays.some(d => dow(d) === e.preferredOff && satisfiesWeeklyOff(opts.history![e.id][d]));
        if (hitCurrent || hitPrev) preferredOffHits++;
      }
    }

    return {
      employeeId: e.id,
      name: e.name,
      podId: e.podId,
      group: scheduleGroupOf(c, e),
      workingDays,
      weeklyOffs,
      leaveDays,
      compOffDays,
      holidayDays,
      weekendRestDays,
      sundaysWorked,
      holidaysWorked,
      coversGiven: empCovers.length,
      maxCoversInWeek,
      longestRun,
      preferredOffHits,
      preferredOffWeeks,
      preferredOffRate: preferredOffWeeks ? Math.round((preferredOffHits / preferredOffWeeks) * 1000) / 1000 : null,
    };
  });

  const groups: ScheduleGroup[] = ['7_DAY', '6_DAY_EX_PH', '6_DAY_EX_SUN_PH', 'LEAD'];
  const byGroup: GroupFairnessSummary[] = groups
    .map(g => {
      const list = employees.filter(x => x.group === g);
      if (!list.length) return null;
      return {
        group: g,
        employeeCount: list.length,
        workingDays: metricSpread(list.map(x => x.workingDays)),
        weekendRestDays: metricSpread(list.map(x => x.weekendRestDays)),
        maxCoversGiven: Math.max(...list.map(x => x.coversGiven)),
        totalCoversGiven: list.reduce((a, b) => a + b.coversGiven, 0),
      };
    })
    .filter((x): x is GroupFairnessSummary => x !== null);

  return {
    month: r.month,
    employees,
    byGroup,
    overall: {
      workingDays: metricSpread(employees.map(x => x.workingDays)),
      weekendRestDays: metricSpread(employees.map(x => x.weekendRestDays)),
      maxCoversGiven: employees.length ? Math.max(...employees.map(x => x.coversGiven)) : 0,
      totalCoversGiven: employees.reduce((a, b) => a + b.coversGiven, 0),
    },
  };
}

// ---------- randomized restarts & scoring ----------
export function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function scoreRoster(data: Dataset, r: Roster, opts: ValidateOptions = {}): RosterScore {
  const issues = validate(data, r, { ...opts, includeSuggestions: false });
  const fairness = computeFairnessStats(data, r, opts);
  const hardErrors = issues.filter(i => i.severity === 'ERROR').length;
  const coversUsed = r.covers.length;
  const maxCoverLoad = fairness.overall.maxCoversGiven;
  const preferenceMisses = fairness.employees.reduce((sum, e) => sum + (e.preferredOffWeeks - e.preferredOffHits), 0);
  const workingDaysSpread = fairness.byGroup
    .filter(g => g.group !== 'LEAD')
    .reduce((sum, g) => sum + g.workingDays.spread, 0);
  return { hardErrors, coversUsed, maxCoverLoad, preferenceMisses, workingDaysSpread };
}

export function compareRosterScores(a: RosterScore, b: RosterScore): number {
  return (a.hardErrors - b.hardErrors)
    || (a.coversUsed - b.coversUsed)
    || (a.maxCoverLoad - b.maxCoverLoad)
    || (a.preferenceMisses - b.preferenceMisses)
    || (a.workingDaysSpread - b.workingDaysSpread);
}

export function generateRosterFromSeed(data: Dataset, month: string, seed: number, restartIndex = 0, opts: Omit<EngineOptions, 'rng'> = {}): Roster {
  if (restartIndex <= 0) return generateRoster(data, month, opts);
  const rng = mulberry32((seed + Math.imul(restartIndex, 0x9E3779B1)) >>> 0);
  return generateRoster(data, month, { ...opts, rng });
}

export function generateBestRoster(data: Dataset, month: string, opts: RestartOptions = {}): BestRosterResult {
  const seed = opts.seed ?? 42;
  const restarts = Math.max(1, opts.restarts ?? 30);
  const timeLimitMs = opts.timeLimitMs ?? 3000;
  const vOpts: ValidateOptions = { history: opts.history, creditLedger: opts.creditLedger };
  const start = Date.now();

  const baseline = generateRoster(data, month, { autoCover: opts.autoCover, history: opts.history });
  const baselineScore = scoreRoster(data, baseline, vOpts);
  let best = baseline;
  let bestScore = baselineScore;
  let restartUsed = 0;
  let runsCompleted = 1;

  for (let i = 1; i < restarts; i++) {
    if (Date.now() - start >= timeLimitMs) break;
    const cand = generateRosterFromSeed(data, month, seed, i, { autoCover: opts.autoCover, history: opts.history });
    const candScore = scoreRoster(data, cand, vOpts);
    runsCompleted++;
    if (compareRosterScores(candScore, bestScore) < 0) {
      best = cand;
      bestScore = candScore;
      restartUsed = i;
    }
  }

  best.meta = { seed, restartUsed, runsCompleted };
  baseline.meta = { seed, restartUsed: 0, runsCompleted };
  return {
    roster: best,
    baseline,
    bestScore,
    baselineScore,
    seed,
    runsCompleted,
    restartUsed,
    improved: compareRosterScores(bestScore, baselineScore) < 0,
  };
}

// ---------- base-plus-log change handling & what-if ----------
export function createManagedRoster(base: Roster, changes: RosterChange[] = []): ManagedRoster {
  return { base: structuredClone(base), changes: structuredClone(changes) };
}

function applySingleChange(data: Dataset, r: Roster, ch: RosterChange): { data: Dataset; roster: Roster; droppedCovers: Cover[] } {
  const data2: Dataset = { ...data, leaves: [...data.leaves] };
  const r2 = structuredClone(r);
  let droppedCovers: Cover[] = [];

  if (ch.type === 'LEAVE') {
    const lv = ch.leave;
    if (!data2.leaves.some(x => x.employeeId === lv.employeeId && x.date === lv.date && x.type === lv.type)) {
      data2.leaves.push(lv);
    }
    if (r2.entries[lv.employeeId]?.[lv.date] !== 'HOLIDAY') {
      r2.entries[lv.employeeId][lv.date] = lv.type === 'COMP_OFF' ? 'COMP_OFF' : 'LEAVE';
    }
    droppedCovers = r2.covers.filter(cv => cv.employeeId === lv.employeeId && cv.date === lv.date);
    r2.covers = r2.covers.filter(cv => !(cv.employeeId === lv.employeeId && cv.date === lv.date));
  } else if (ch.type === 'MANUAL_EDIT') {
    const kind = ch.editKind ?? 'SET_STATUS';
    if (kind === 'SET_STATUS' && ch.date && ch.status) {
      r2.entries[ch.employeeId][ch.date] = ch.status;
      if (ch.status !== 'WORK') {
        droppedCovers = r2.covers.filter(cv => cv.employeeId === ch.employeeId && cv.date === ch.date);
        r2.covers = r2.covers.filter(cv => !(cv.employeeId === ch.employeeId && cv.date === ch.date));
      }
    } else if (kind === 'ADD_COVER' && ch.cover) {
      const cv = ch.cover;
      if (!r2.covers.some(x => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date)) {
        r2.covers.push(cv);
      }
    } else if (kind === 'REMOVE_COVER' && ch.cover) {
      const cv = ch.cover;
      droppedCovers = r2.covers.filter(x => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date);
      r2.covers = r2.covers.filter(x => !(x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date));
    } else if (kind === 'SWAP_OFF' && ch.swap) {
      r2.entries[ch.employeeId][ch.swap.from] = 'WORK';
      r2.entries[ch.employeeId][ch.swap.to] = 'WEEKLY_OFF';
      droppedCovers = r2.covers.filter(cv => cv.employeeId === ch.employeeId && cv.date === ch.swap!.to);
      r2.covers = r2.covers.filter(cv => !(cv.employeeId === ch.employeeId && cv.date === ch.swap!.to));
    }
  } else if (ch.type === 'SUGGESTION') {
    for (const m of ch.suggestion.apply?.moves ?? []) {
      r2.entries[m.employeeId][m.from] = 'WORK';
      r2.entries[m.employeeId][m.to] = 'WEEKLY_OFF';
      const movedDrops = r2.covers.filter(cv => cv.employeeId === m.employeeId && cv.date === m.to);
      droppedCovers.push(...movedDrops);
      r2.covers = r2.covers.filter(cv => !(cv.employeeId === m.employeeId && cv.date === m.to));
    }
    for (const cv of ch.suggestion.apply?.covers ?? []) {
      if (!r2.covers.some(x => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date)) {
        r2.covers.push(cv);
      }
    }
  }

  return { data: data2, roster: r2, droppedCovers };
}

export function replayRoster(data: Dataset, managed: ManagedRoster, opts: ValidateOptions = {}) {
  let curData: Dataset = { ...data, leaves: [...data.leaves] };
  let curRoster = structuredClone(managed.base);
  for (const ch of managed.changes) {
    const res = applySingleChange(curData, curRoster, ch);
    curData = res.data;
    curRoster = res.roster;
  }
  const issues = validate(curData, curRoster, opts);
  return { data: curData, roster: curRoster, issues };
}

export function addRosterChange(data: Dataset, managed: ManagedRoster, change: RosterChange, opts: ValidateOptions = {}) {
  const before = replayRoster(data, managed, opts);
  const step = applySingleChange(before.data, before.roster, change);
  const storedChange: RosterChange = { ...structuredClone(change), droppedCovers: step.droppedCovers };
  const nextManaged: ManagedRoster = { base: managed.base, changes: [...managed.changes, storedChange] };
  const afterIssues = validate(step.data, step.roster, opts);
  return {
    managed: nextManaged,
    data: step.data,
    roster: step.roster,
    droppedCovers: step.droppedCovers,
    issues: afterIssues,
    newIssues: afterIssues.filter(i => !before.issues.some(b => b.id === i.id)),
  };
}

export function removeRosterChange(data: Dataset, managed: ManagedRoster, changeId: string, opts: ValidateOptions = {}) {
  const removed = managed.changes.find(c => c.id === changeId);
  const nextManaged: ManagedRoster = {
    base: managed.base,
    changes: managed.changes.filter(c => c.id !== changeId),
  };
  const replayed = replayRoster(data, nextManaged, opts);
  const c = new Ctx(replayed.data);
  const restoredCovers: Cover[] = [];
  const unrestoredCovers: { cover: Cover; reason: string }[] = [];

  for (const cv of removed?.droppedCovers ?? []) {
    const present = replayed.roster.covers.some(x => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date);
    const workingOnDay = replayed.roster.entries[cv.employeeId]?.[cv.date] === 'WORK';
    const proc = c.procById.get(cv.processId);
    const neededOnDay = proc ? c.required(proc, cv.date) > 0 : false;
    if (present && workingOnDay && neededOnDay) {
      restoredCovers.push(cv);
    } else {
      const reason = !present ? 'no longer present after remaining changes'
        : !workingOnDay ? `${c.name(cv.employeeId)} is not WORK on ${cv.date}`
        : 'process does not require coverage on that day';
      if (present) {
        replayed.roster.covers = replayed.roster.covers.filter(x => !(x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date));
      }
      unrestoredCovers.push({ cover: cv, reason });
    }
  }

  return {
    managed: nextManaged,
    data: replayed.data,
    roster: replayed.roster,
    issues: validate(replayed.data, replayed.roster, opts),
    restoredCovers,
    unrestoredCovers,
  };
}

export function simulateWhatIf(data: Dataset, managed: ManagedRoster, changes: RosterChange[], opts: ValidateOptions = {}) {
  const before = replayRoster(data, managed, opts);
  let curManaged = createManagedRoster(managed.base, managed.changes);
  const droppedCovers: Cover[] = [];
  for (const ch of changes) {
    const res = addRosterChange(data, curManaged, ch, opts);
    curManaged = res.managed;
    droppedCovers.push(...res.droppedCovers);
  }
  const after = replayRoster(data, curManaged, opts);
  return {
    beforeRoster: before.roster,
    afterRoster: after.roster,
    beforeIssues: before.issues,
    afterIssues: after.issues,
    newIssues: after.issues.filter(i => !before.issues.some(b => b.id === i.id)),
    resolvedIssues: before.issues.filter(i => !after.issues.some(a => a.id === i.id)),
    droppedCovers,
  };
}

// ---------- coverage grid for the UI ----------
export function coverageGrid(data: Dataset, r: Roster) {
  const c = new Ctx(data), dates = monthDates(r.month);
  return data.processes.map(p => ({ processId: p.id, label: c.label(p),
    days: dates.map(d => { const req = c.required(p, d); return { date: d, required: req, have: working(c, r, p.id, d), ok: working(c, r, p.id, d) >= req }; }) }));
}
