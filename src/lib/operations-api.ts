import type {
  ApplyChangeRequest,
  ApplyChangeResponse,
  CellDiff,
  CoverageDiffItem,
  IssueCounts,
  RippleItem,
  ValidateResponse,
  WhatIfRequest,
  WhatIfResponse,
} from '../contracts';
import {
  addRosterChange,
  computeFairnessStats,
  createManagedRoster,
  Ctx,
  generateBestRoster,
  monthDates,
  replayRoster,
  validate,
  working,
  type Cover,
  type Dataset,
  type Issue,
  type Roster,
  type RosterChange,
} from '../engine';
import { invokeEdgeFunction } from './api';
import type { RosterSnapshotData } from './roster-api';
import { supabase } from './supabase';

export interface ChangeSubmitResult {
  ok: boolean;
  conflict?: boolean;
  latestVersion?: number;
  data?: ApplyChangeResponse;
  errorMessage?: string;
}

export async function submitRosterChange(req: ApplyChangeRequest): Promise<ChangeSubmitResult> {
  try {
    const res = await invokeEdgeFunction<ApplyChangeResponse>('apply-change', req);
    if (res.ok && res.data) return { ok: true, data: res.data };
    const code = res.error?.code;
    if (code === 'VERSION_CONFLICT') {
      const details = (res.error as { details?: { latestVersion?: number } })?.details;
      return {
        ok: false,
        conflict: true,
        latestVersion: details?.latestVersion,
        errorMessage: 'Someone changed this roster while you were editing. Reload to see the latest version.',
      };
    }
    return {
      ok: false,
      errorMessage: res.error?.message || 'Change could not be saved. Make sure Edge Function apply-change is deployed.',
    };
  } catch (err) {
    return {
      ok: false,
      errorMessage: err instanceof Error ? err.message : 'Unable to reach apply-change Edge Function.',
    };
  }
}

function countIssues(issues: Issue[]): IssueCounts {
  return {
    errors: issues.filter(i => i.severity === 'ERROR').length,
    warnings: issues.filter(i => i.severity === 'WARNING').length,
    info: issues.filter(i => i.severity === 'INFO').length,
    gaps: issues.filter(i => i.code === 'COVERAGE_GAP').length,
  };
}

function computeRipple(data: Dataset, beforeRoster: Roster, afterRoster: Roster): RippleItem[] {
  const c = new Ctx(data);
  const dates = monthDates(afterRoster.month);
  const out: RippleItem[] = [];
  for (const d of dates) {
    for (const p of c.activeProcesses) {
      const beforeHave = working(c, beforeRoster, p.id, d);
      const afterHave = working(c, afterRoster, p.id, d);
      if (beforeHave !== afterHave) {
        out.push({
          brandId: p.brandId,
          brandName: c.brandById.get(p.brandId)?.name ?? p.brandId,
          processId: p.id,
          processName: p.name,
          date: d,
          beforeHave,
          afterHave,
          required: c.required(p, d),
        });
      }
    }
  }
  return out;
}

export interface DryRunResult {
  afterRoster: Roster;
  beforeIssues: Issue[];
  afterIssues: Issue[];
  newIssues: Issue[];
  resolvedIssues: Issue[];
  droppedCovers: Cover[];
  ripple: RippleItem[];
  source: 'edge-function' | 'local-engine';
}

export async function runDryRunPreview(
  snapshot: RosterSnapshotData,
  proposedEdits: RosterChange[],
  includeSuggestions = false,
): Promise<DryRunResult> {
  const baseManaged = createManagedRoster(snapshot.roster);
  let curManaged = baseManaged;
  const droppedCovers: Cover[] = [];
  let curData = snapshot.dataset;
  let curRoster = snapshot.roster;

  for (const ch of proposedEdits) {
    const step = addRosterChange(snapshot.dataset, curManaged, ch, { includeSuggestions: false });
    curManaged = step.managed;
    curData = step.data;
    curRoster = step.roster;
    droppedCovers.push(...step.droppedCovers);
  }

  let afterIssues = validate(curData, curRoster, { includeSuggestions });
  let source: DryRunResult['source'] = 'local-engine';
  try {
    const edge = await invokeEdgeFunction<ValidateResponse>('validate', {
      rosterId: snapshot.rosterId,
      baseVersion: snapshot.version,
      proposedEdits,
      includeSuggestions,
      compareToCurrent: true,
    });
    if (edge.ok && edge.data?.issues) {
      afterIssues = edge.data.issues;
      source = 'edge-function';
    }
  } catch {
    // Fallback to exact shared pure engine preview above
  }

  return {
    afterRoster: curRoster,
    beforeIssues: snapshot.issues,
    afterIssues,
    newIssues: afterIssues.filter(i => !snapshot.issues.some(b => b.id === i.id)),
    resolvedIssues: snapshot.issues.filter(i => !afterIssues.some(a => a.id === i.id)),
    droppedCovers,
    ripple: computeRipple(curData, snapshot.roster, curRoster),
    source,
  };
}

export interface WhatIfSimResult extends WhatIfResponse {
  afterRoster: Roster;
  source: 'edge-function' | 'local-engine';
}

export async function runWhatIfSimulation(
  snapshot: RosterSnapshotData,
  req: Omit<WhatIfRequest, 'rosterId'>,
): Promise<WhatIfSimResult> {
  const simData: Dataset = structuredClone(snapshot.dataset);
  for (const bu of req.brandUpdates ?? []) {
    const p = simData.processes.find(x => x.id === bu.processId);
    if (!p) continue;
    if (bu.calendar) p.calendar = bu.calendar;
    if (bu.minStaff !== undefined) p.minStaff = bu.minStaff;
    if (bu.minStaffByWeekday) p.minStaffByWeekday = { ...(p.minStaffByWeekday ?? {}), ...bu.minStaffByWeekday };
  }
  for (const empId of req.employeeUpdates?.removeEmployeeIds ?? []) {
    simData.assignments = simData.assignments.filter(a => a.employeeId !== empId);
  }
  for (const re of req.employeeUpdates?.reassign ?? []) {
    const rm = new Set(re.removeProcessIds ?? []);
    simData.assignments = simData.assignments.filter(a => !(a.employeeId === re.employeeId && rm.has(a.processId)));
    for (const pid of re.addProcessIds ?? []) {
      if (!simData.assignments.some(a => a.employeeId === re.employeeId && a.processId === pid)) {
        simData.assignments.push({ employeeId: re.employeeId, processId: pid });
      }
    }
  }

  let afterRoster: Roster;
  let afterData = simData;
  let afterIssues: Issue[];
  const regenerated = Boolean(req.regenerate);

  if (regenerated) {
    const res = generateBestRoster(simData, snapshot.month, {
      seed: snapshot.seed ?? 42,
      restarts: 10,
      timeLimitMs: 1200,
    });
    afterRoster = res.roster;
    afterIssues = validate(simData, afterRoster, { includeSuggestions: true });
  } else {
    let curManaged = createManagedRoster(snapshot.roster);
    for (const ch of req.changes ?? []) {
      curManaged = addRosterChange(simData, curManaged, ch, { includeSuggestions: false }).managed;
    }
    const replayed = replayRoster(simData, curManaged, { includeSuggestions: true });
    afterData = replayed.data;
    afterRoster = replayed.roster;
    afterIssues = replayed.issues;
  }

  const dates = monthDates(snapshot.month);
  const beforeCtx = new Ctx(snapshot.dataset);
  const afterCtx = new Ctx(afterData);

  const cellChanges: CellDiff[] = [];
  for (const e of snapshot.dataset.employees) {
    for (const d of dates) {
      const from = snapshot.roster.entries[e.id]?.[d];
      const to = afterRoster.entries[e.id]?.[d];
      if (from && to && from !== to) {
        cellChanges.push({ employeeId: e.id, employeeName: beforeCtx.name(e.id), date: d, from, to });
      }
    }
  }

  const coverageDiff: CoverageDiffItem[] = [];
  for (const d of dates) {
    for (const p of afterCtx.activeProcesses) {
      const bProc = beforeCtx.procById.get(p.id);
      const bReq = bProc ? beforeCtx.required(bProc, d) : 0;
      const aReq = afterCtx.required(p, d);
      const bHave = bProc ? working(beforeCtx, snapshot.roster, p.id, d) : 0;
      const aHave = working(afterCtx, afterRoster, p.id, d);
      if (bReq !== aReq || bHave !== aHave) {
        coverageDiff.push({
          processId: p.id,
          label: afterCtx.label(p),
          date: d,
          beforeRequired: bReq,
          afterRequired: aReq,
          beforeHave: bHave,
          afterHave: aHave,
        });
      }
    }
  }

  const hasConfigEdits = Boolean(
    req.brandUpdates?.length ||
      req.employeeUpdates?.removeEmployeeIds?.length ||
      req.employeeUpdates?.reassign?.length ||
      req.regenerate,
  );
  const promotePayload: Omit<ApplyChangeRequest, 'requestId'>[] | undefined =
    !hasConfigEdits && req.changes?.length
      ? req.changes
          .map((ch): Omit<ApplyChangeRequest, 'requestId'> | null => {
            if (ch.type === 'LEAVE') {
              return {
                rosterId: snapshot.rosterId,
                baseVersion: snapshot.version,
                reason: ch.reason ?? 'Promoted from What-If scenario',
                action: { kind: 'ADD_LEAVE', employeeId: ch.leave.employeeId, date: ch.leave.date, leaveType: ch.leave.type },
              };
            }
            if (ch.type === 'MANUAL_EDIT') {
              return {
                rosterId: snapshot.rosterId,
                baseVersion: snapshot.version,
                reason: ch.reason ?? 'Promoted from What-If scenario',
                action: {
                  kind: 'MANUAL_EDIT',
                  editKind: ch.editKind,
                  employeeId: ch.employeeId,
                  date: ch.date,
                  status: ch.status,
                  cover: ch.cover,
                  swap: ch.swap,
                },
              };
            }
            return null;
          })
          .filter((x): x is Omit<ApplyChangeRequest, 'requestId'> => x !== null)
      : undefined;

  return {
    rosterId: snapshot.rosterId,
    version: snapshot.version,
    regenerated,
    beforeCounts: countIssues(snapshot.issues),
    afterCounts: countIssues(afterIssues),
    newIssues: afterIssues.filter(i => !snapshot.issues.some(b => b.id === i.id)),
    resolvedIssues: snapshot.issues.filter(i => !afterIssues.some(a => a.id === i.id)),
    cellChanges,
    coverageDiff,
    fairnessBefore: computeFairnessStats(snapshot.dataset, snapshot.roster),
    fairnessAfter: computeFairnessStats(afterData, afterRoster),
    promotePayload,
    afterRoster,
    source: 'local-engine',
  };
}

// ---------- Scenario B Brand Capacity Card ----------
export interface BrandCapacityEntry {
  brandName: string;
  processName: string;
  required: number;
  haveAfter: number;
  verdict: string;
  covered: boolean;
  colleagues: { name: string; status: string; canCoverWithoutBreakingOwn: boolean }[];
}

export function computeBrandCapacity(snapshot: RosterSnapshotData, employeeId: string, date: string): BrandCapacityEntry[] {
  const c = new Ctx(snapshot.dataset);
  const empProcs = c.procsOf.get(employeeId) ?? [];
  const entries: BrandCapacityEntry[] = [];

  for (const p of empProcs) {
    const req = c.required(p, date);
    if (req === 0) continue;
    const brandName = c.brandById.get(p.brandId)?.name ?? p.brandId;
    const brandPeerIds = [...(c.brandStaff.get(p.brandId) ?? new Set<string>())].filter(id => id !== employeeId);
    const haveAfter = Math.max(
      0,
      working(c, snapshot.roster, p.id, date) - (snapshot.roster.entries[employeeId]?.[date] === 'WORK' ? 1 : 0),
    );
    const colleagues = brandPeerIds.map(pid => {
      const st = snapshot.roster.entries[pid]?.[date] ?? 'WORK';
      const canCover = st === 'WORK' && !snapshot.roster.covers.some(cv => cv.employeeId === pid && cv.date === date);
      return { name: c.name(pid), status: st, canCoverWithoutBreakingOwn: canCover };
    });
    const bestPeer = colleagues.find(col => col.canCoverWithoutBreakingOwn);
    const covered = haveAfter >= req;
    const verdict = covered
      ? 'Yes, remaining assigned staff already meets requirement.'
      : bestPeer
      ? `Yes, can be covered by ${bestPeer.name} (same brand).`
      : 'No, remaining team cannot cover without breaking rules or pulling from the pod.';

    entries.push({ brandName, processName: p.name, required: req, haveAfter, verdict, covered, colleagues });
  }
  return entries;
}

// ---------- 6.5 History & Audit loaders ----------
export interface VersionRow {
  id: string;
  version: number;
  reason: string;
  errorCount: number;
  warningCount: number;
  createdBy: string;
  createdAt: string;
  snapshot: Roster;
}

export interface AuditRow {
  id: string;
  action: string;
  actor: string;
  beforeSummary: Record<string, number> | null;
  afterSummary: Record<string, number> | null;
  createdAt: string;
}

export interface ActiveChangeRow {
  id: string;
  seq: number;
  type: string;
  reason: string | null;
  active: boolean;
  payload: RosterChange;
  createdAt: string;
}

export async function fetchRosterHistory(rosterId: string): Promise<{
  versions: VersionRow[];
  audit: AuditRow[];
  changes: ActiveChangeRow[];
}> {
  const [vRes, aRes, cRes] = await Promise.all([
    supabase
      .from('roster_versions')
      .select('id,version,reason,error_count,warning_count,created_by,created_at,snapshot')
      .eq('roster_id', rosterId)
      .order('version', { ascending: false }),
    supabase
      .from('roster_audit_log')
      .select('id,action,actor,before_summary,after_summary,created_at')
      .eq('roster_id', rosterId)
      .order('created_at', { ascending: false }),
    supabase
      .from('roster_changes')
      .select('id,seq,type,reason,active,payload,created_at')
      .eq('roster_id', rosterId)
      .order('seq', { ascending: false }),
  ]);

  if (vRes.error) throw new Error(vRes.error.message);
  if (aRes.error) throw new Error(aRes.error.message);
  if (cRes.error) throw new Error(cRes.error.message);

  return {
    versions: (vRes.data ?? []).map(v => ({
      id: v.id as string,
      version: Number(v.version),
      reason: v.reason as string,
      errorCount: Number(v.error_count),
      warningCount: Number(v.warning_count),
      createdBy: v.created_by as string,
      createdAt: v.created_at as string,
      snapshot: v.snapshot as Roster,
    })),
    audit: (aRes.data ?? []).map(a => ({
      id: a.id as string,
      action: a.action as string,
      actor: a.actor as string,
      beforeSummary: (a.before_summary as Record<string, number> | null) ?? null,
      afterSummary: (a.after_summary as Record<string, number> | null) ?? null,
      createdAt: a.created_at as string,
    })),
    changes: (cRes.data ?? []).map(c => ({
      id: c.id as string,
      seq: Number(c.seq),
      type: c.type as string,
      reason: (c.reason as string | null) ?? null,
      active: Boolean(c.active),
      payload: c.payload as RosterChange,
      createdAt: c.created_at as string,
    })),
  };
}
