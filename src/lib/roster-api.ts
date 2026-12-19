import type { GenerateResponse, ValidateResponse } from '../contracts';
import { loadCarryInHistoryFromDb, loadCompOffCredits, loadDataset, loadRoster } from '../db';
import {
  computeFairnessStats,
  Ctx,
  monthDates,
  replayRoster,
  validate,
  working,
  type Cover,
  type Dataset,
  type FairnessReport,
  type Issue,
  type Roster,
  type Status,
} from '../engine';
import { invokeEdgeFunction } from './api';
import { supabase } from './supabase';

export type CoverageState = 'OK' | 'COVERED' | 'GAP' | 'OFF';

export interface ProcessDayCoverage {
  date: string;
  required: number;
  have: number;
  directHave: number;
  coverStaff: Cover[];
  state: CoverageState;
}

export interface ProcessCoverageRow {
  processId: string;
  brandId: string;
  brandName: string;
  processName: string;
  label: string;
  calendar: string;
  gapCount: number;
  coverDayCount: number;
  days: ProcessDayCoverage[];
  dayMap: Map<string, ProcessDayCoverage>;
}

export interface RosterSnapshotData {
  rosterId: string;
  month: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  seed: number | null;
  staleSince: string | null;
  version: number;
  roster: Roster;
  dataset: Dataset;
  issues: Issue[];
  fairness: FairnessReport;
  hasPrevHistory: boolean;
  validationSource: 'edge-function' | 'db-snapshot';
  coverageRows: ProcessCoverageRow[];
  coverageByProc: Map<string, ProcessCoverageRow>;
  // O(1) lookup maps for grid & conflicts panel
  coversGivenByEmpDate: Map<string, Cover[]>;
  coversReceivedByProcDate: Map<string, Cover[]>;
  coverTotalsByEmp: Map<string, number>;
  issuesByEmpDate: Map<string, Issue[]>;
  issuesByProcDate: Map<string, Issue[]>;
  issuesByEmp: Map<string, Issue[]>;
  issuesByProc: Map<string, Issue[]>;
  structuralByProc: Map<string, Issue[]>;
  holidayByDate: Map<string, string>;
}

export interface PreflightSummary {
  activeEmployees: number;
  activeProcesses: number;
  holidaysInMonth: { date: string; name: string }[];
  hasPrevMonthPublished: boolean;
  prevMonth: string;
}

function prevMonthStr(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 2, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function fetchPreflight(month: string): Promise<PreflightSummary> {
  const prevMonth = prevMonthStr(month);
  const [data, prevRes] = await Promise.all([
    loadDataset(supabase),
    supabase.from('rosters').select('id').eq('month', prevMonth).eq('status', 'PUBLISHED').maybeSingle(),
  ]);
  const activeEmployees = data.employees.filter(e => e.active !== false).length;
  const activeBrands = new Set(data.brands.filter(b => b.active !== false).map(b => b.id));
  const activeProcesses = data.processes.filter(p => p.active !== false && activeBrands.has(p.brandId)).length;
  const holidaysInMonth = data.holidays.filter(h => h.date.startsWith(month));
  return {
    activeEmployees,
    activeProcesses,
    holidaysInMonth,
    hasPrevMonthPublished: Boolean(prevRes.data),
    prevMonth,
  };
}

function buildSnapshot(
  rosterId: string,
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED',
  seed: number | null,
  staleSince: string | null,
  version: number,
  roster: Roster,
  dataset: Dataset,
  issues: Issue[],
  hasPrevHistory: boolean,
  validationSource: 'edge-function' | 'db-snapshot',
): RosterSnapshotData {
  const c = new Ctx(dataset);
  const dates = monthDates(roster.month);
  const holidayByDate = new Map(dataset.holidays.map(h => [h.date, h.name]));

  const coversGivenByEmpDate = new Map<string, Cover[]>();
  const coversReceivedByProcDate = new Map<string, Cover[]>();
  const coverTotalsByEmp = new Map<string, number>();

  for (const cv of roster.covers) {
    const eKey = `${cv.employeeId}|${cv.date}`;
    if (!coversGivenByEmpDate.has(eKey)) coversGivenByEmpDate.set(eKey, []);
    coversGivenByEmpDate.get(eKey)!.push(cv);

    const pKey = `${cv.processId}|${cv.date}`;
    if (!coversReceivedByProcDate.has(pKey)) coversReceivedByProcDate.set(pKey, []);
    coversReceivedByProcDate.get(pKey)!.push(cv);

    coverTotalsByEmp.set(cv.employeeId, (coverTotalsByEmp.get(cv.employeeId) || 0) + 1);
  }

  const issuesByEmpDate = new Map<string, Issue[]>();
  const issuesByProcDate = new Map<string, Issue[]>();
  const issuesByEmp = new Map<string, Issue[]>();
  const issuesByProc = new Map<string, Issue[]>();
  const structuralByProc = new Map<string, Issue[]>();

  for (const iss of issues) {
    if (iss.employeeId) {
      if (!issuesByEmp.has(iss.employeeId)) issuesByEmp.set(iss.employeeId, []);
      issuesByEmp.get(iss.employeeId)!.push(iss);
      if (iss.date) {
        const k = `${iss.employeeId}|${iss.date}`;
        if (!issuesByEmpDate.has(k)) issuesByEmpDate.set(k, []);
        issuesByEmpDate.get(k)!.push(iss);
      }
    }
    if (iss.processId) {
      if (!issuesByProc.has(iss.processId)) issuesByProc.set(iss.processId, []);
      issuesByProc.get(iss.processId)!.push(iss);
      if (iss.code === 'STRUCTURAL' || iss.code === 'NO_STAFF') {
        if (!structuralByProc.has(iss.processId)) structuralByProc.set(iss.processId, []);
        structuralByProc.get(iss.processId)!.push(iss);
      }
      if (iss.date) {
        const k = `${iss.processId}|${iss.date}`;
        if (!issuesByProcDate.has(k)) issuesByProcDate.set(k, []);
        issuesByProcDate.get(k)!.push(iss);
      }
    }
  }

  const coverageRows: ProcessCoverageRow[] = c.activeProcesses.map(p => {
    const brandName = c.brandById.get(p.brandId)?.name ?? p.brandId;
    const staff = c.staffOf.get(p.id) ?? [];
    let gapCount = 0;
    let coverDayCount = 0;
    const dayMap = new Map<string, ProcessDayCoverage>();

    const days: ProcessDayCoverage[] = dates.map(d => {
      const required = c.required(p, d);
      if (required === 0) {
        const cell: ProcessDayCoverage = { date: d, required: 0, have: 0, directHave: 0, coverStaff: [], state: 'OFF' };
        dayMap.set(d, cell);
        return cell;
      }
      const have = working(c, roster, p.id, d);
      let directHave = 0;
      for (const eid of staff) if (roster.entries[eid]?.[d] === 'WORK') directHave++;
      const coverStaff = (coversReceivedByProcDate.get(`${p.id}|${d}`) ?? []).filter(
        cv => roster.entries[cv.employeeId]?.[d] === 'WORK',
      );
      let state: CoverageState;
      if (have < required) {
        state = 'GAP';
        gapCount++;
      } else if (directHave < required && coverStaff.length > 0) {
        state = 'COVERED';
        coverDayCount++;
      } else {
        state = 'OK';
      }
      const cell: ProcessDayCoverage = { date: d, required, have, directHave, coverStaff, state };
      dayMap.set(d, cell);
      return cell;
    });

    return {
      processId: p.id,
      brandId: p.brandId,
      brandName,
      processName: p.name,
      label: `${brandName} · ${p.name}`,
      calendar: p.calendar,
      gapCount,
      coverDayCount,
      days,
      dayMap,
    };
  });

  const coverageByProc = new Map(coverageRows.map(r => [r.processId, r]));
  const fairness = computeFairnessStats(dataset, roster);

  return {
    rosterId,
    month: roster.month,
    status,
    seed,
    staleSince,
    version,
    roster,
    dataset,
    issues,
    fairness,
    hasPrevHistory,
    validationSource,
    coverageRows,
    coverageByProc,
    coversGivenByEmpDate,
    coversReceivedByProcDate,
    coverTotalsByEmp,
    issuesByEmpDate,
    issuesByProcDate,
    issuesByEmp,
    issuesByProc,
    structuralByProc,
    holidayByDate,
  };
}

export async function fetchActiveRosterSnapshot(month: string): Promise<RosterSnapshotData | null> {
  // Prefer PUBLISHED, else newest DRAFT
  const { data: rows, error } = await supabase
    .from('rosters')
    .select('id,month,status,seed,stale_since,created_at')
    .eq('month', month)
    .in('status', ['PUBLISHED', 'DRAFT'])
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  if (!rows?.length) return null;

  const chosen = rows.find(r => r.status === 'PUBLISHED') ?? rows[0];
  const rosterId = chosen.id as string;
  const [dataset, loaded, creditLedger] = await Promise.all([
    loadDataset(supabase),
    loadRoster(supabase, rosterId),
    loadCompOffCredits(supabase),
  ]);
  if (!loaded) return null;

  const { history } = await loadCarryInHistoryFromDb(supabase, dataset, month);
  const replayed = replayRoster(dataset, loaded.managed, { history, creditLedger, includeSuggestions: true });
  const roster = loaded.versionSnapshot ?? replayed.roster;

  // Use Edge Function /validate when deployed; gracefully fall back to shared validator on DB snapshot
  let issues: Issue[] = validate(dataset, roster, { history, creditLedger, includeSuggestions: true });
  let validationSource: 'edge-function' | 'db-snapshot' = 'db-snapshot';
  try {
    const edgeRes = await invokeEdgeFunction<ValidateResponse>('validate', {
      rosterId,
      version: loaded.activeVersion,
      includeSuggestions: true,
    });
    if (edgeRes.ok && edgeRes.data?.issues) {
      issues = edgeRes.data.issues;
      validationSource = 'edge-function';
    }
  } catch {
    // Edge Function not yet deployed in Supabase Cloud; use exact shared engine output above
  }

  return buildSnapshot(
    rosterId,
    loaded.record.status,
    loaded.record.seed,
    (chosen.stale_since as string | null) ?? null,
    loaded.activeVersion,
    roster,
    dataset,
    issues,
    Boolean(history),
    validationSource,
  );
}

export async function triggerGenerateMonth(month: string, opts?: { seed?: number; autoCover?: boolean }): Promise<GenerateResponse> {
  const res = await invokeEdgeFunction<GenerateResponse>('generate', {
    month,
    seed: opts?.seed,
    autoCover: opts?.autoCover ?? true,
    restarts: 30,
  });
  if (!res.ok || !res.data) {
    throw new Error(
      res.error?.message ||
        'Could not reach Supabase Edge Function "generate". Deploy supabase/functions/generate to enable browser generation.',
    );
  }
  return res.data;
}

export function statusShortCode(s: Status | undefined): string {
  if (s === 'WEEKLY_OFF') return 'WO';
  if (s === 'HOLIDAY') return 'PH';
  if (s === 'LEAVE') return 'L';
  if (s === 'COMP_OFF') return 'CO';
  return '';
}
