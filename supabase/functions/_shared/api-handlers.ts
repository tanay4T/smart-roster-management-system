import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ApiResponse,
  ApplyChangeRequest,
  ApplyChangeResponse,
  CellDiff,
  CoverageDiffItem,
  ErrorCode,
  GenerateRequest,
  GenerateResponse,
  IssueCounts,
  RippleItem,
  ValidateRequest,
  ValidateResponse,
  WhatIfRequest,
  WhatIfResponse,
} from './contracts.ts';
import { ERROR_STATUS } from './contracts.ts';
import {
  applyChangeViaRpc,
  loadCarryInHistoryFromDb,
  loadCompOffCredits,
  loadDataset,
  loadRoster,
  saveRosterViaRpc,
} from './db.ts';
import {
  addRosterChange,
  computeFairnessStats,
  Ctx,
  generateBestRoster,
  monthDates,
  reconcileCompOffCredits,
  removeRosterChange,
  replayRoster,
  validate,
  working,
  type Cover,
  type Dataset,
  type Issue,
  type Roster,
  type RosterChange,
} from './engine.ts';

export interface HandlerResult<T> {
  status: number;
  body: ApiResponse<T>;
}

function ok<T>(requestId: string, startMs: number, data: T): HandlerResult<T> {
  return {
    status: 200,
    body: { ok: true, requestId, durationMs: Date.now() - startMs, data },
  };
}

function fail<T = never>(
  requestId: string,
  startMs: number,
  code: ErrorCode,
  message: string,
  details?: unknown,
): HandlerResult<T> {
  return {
    status: ERROR_STATUS[code],
    body: {
      ok: false,
      requestId,
      durationMs: Date.now() - startMs,
      error: { code, message, ...(details !== undefined ? { details } : {}) },
    },
  };
}

function countIssues(issues: Issue[]): IssueCounts {
  return {
    errors: issues.filter(i => i.severity === 'ERROR').length,
    warnings: issues.filter(i => i.severity === 'WARNING').length,
    info: issues.filter(i => i.severity === 'INFO').length,
    gaps: issues.filter(i => i.code === 'COVERAGE_GAP').length,
  };
}

function groupIssues(issues: Issue[]) {
  return {
    ERROR: issues.filter(i => i.severity === 'ERROR'),
    WARNING: issues.filter(i => i.severity === 'WARNING'),
    INFO: issues.filter(i => i.severity === 'INFO'),
  };
}

function mapRpcError(msg: string): { code: ErrorCode; message: string; details?: unknown } {
  if (msg.includes('PUBLISHED_LOCKED')) {
    return { code: 'PUBLISHED_LOCKED', message: 'A published roster already exists for this month.' };
  }
  if (msg.includes('NOT_FOUND')) {
    return { code: 'NOT_FOUND', message: 'Roster not found.' };
  }
  if (msg.includes('ARCHIVED')) {
    return { code: 'PUBLISHED_LOCKED', message: 'Archived rosters cannot be modified.' };
  }
  if (msg.includes('PUBLISH_BLOCKED')) {
    return { code: 'INFEASIBLE_REQUEST', message: 'Cannot publish roster while validation errors remain.' };
  }
  const vcMatch = msg.match(/VERSION_CONFLICT:(\d+)/);
  if (vcMatch) {
    const latestVersion = Number(vcMatch[1]);
    return {
      code: 'VERSION_CONFLICT',
      message: `Roster version conflict: latest version is v${latestVersion}.`,
      details: { latestVersion },
    };
  }
  return { code: 'INTERNAL', message: msg };
}

function computeRipple(data: Dataset, beforeRoster: Roster, afterRoster: Roster): RippleItem[] {
  const c = new Ctx(data);
  const dates = monthDates(afterRoster.month);
  const ripple: RippleItem[] = [];
  for (const d of dates) {
    for (const p of data.processes) {
      const beforeHave = working(c, beforeRoster, p.id, d);
      const afterHave = working(c, afterRoster, p.id, d);
      if (beforeHave !== afterHave) {
        ripple.push({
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
  return ripple;
}

// ---------- 3.1 generate ----------
export async function handleGenerate(
  client: SupabaseClient,
  req: GenerateRequest,
  requestId: string = crypto.randomUUID(),
): Promise<HandlerResult<GenerateResponse>> {
  const startMs = Date.now();
  if (!req || typeof req.month !== 'string' || !/^\d{4}-\d{2}$/.test(req.month)) {
    return fail(requestId, startMs, 'BAD_INPUT', 'month must be in YYYY-MM format.');
  }
  const seed = req.seed ?? Math.floor(Math.random() * 100_000);
  const restarts = Math.min(50, Math.max(1, req.restarts ?? 30));
  const timeBudgetMs = Math.min(10_000, Math.max(200, req.timeBudgetMs ?? 1500));
  const autoCover = req.autoCover ?? true;

  try {
    const { data: existingPub, error: pubErr } = await client
      .from('rosters')
      .select('id')
      .eq('month', req.month)
      .eq('status', 'PUBLISHED')
      .maybeSingle();
    if (pubErr) return fail(requestId, startMs, 'INTERNAL', pubErr.message);
    if (existingPub) {
      return fail(requestId, startMs, 'PUBLISHED_LOCKED', `A PUBLISHED roster already exists for ${req.month}. Use apply-change to update it.`);
    }

    const data = await loadDataset(client);
    if (!data.employees.length || !data.processes.length) {
      return fail(requestId, startMs, 'INFEASIBLE_REQUEST', 'At least one employee and one process are required to generate a roster.');
    }

    const [{ history, prevRosterId }, creditLedger] = await Promise.all([
      loadCarryInHistoryFromDb(client, data, req.month),
      loadCompOffCredits(client),
    ]);

    const best = generateBestRoster(data, req.month, {
      seed,
      restarts,
      timeLimitMs: timeBudgetMs,
      autoCover,
      history,
      creditLedger,
    });

    const issues = validate(data, best.roster, { history, creditLedger, includeSuggestions: true });
    const fairness = computeFairnessStats(data, best.roster, { history, creditLedger });
    const counts = countIssues(issues);

    const saved = await saveRosterViaRpc(client, {
      data,
      base: best.roster,
      status: 'DRAFT',
      seed,
      prevRosterId: prevRosterId ?? null,
      reason: `Generated draft (${best.runsCompleted} restart(s), seed ${seed})`,
      actor: req.actor ?? 'manager',
      history,
      creditLedger,
      requestId,
    });

    return ok(requestId, startMs, {
      rosterId: saved.rosterId,
      version: saved.version,
      month: req.month,
      status: 'DRAFT',
      partial: best.runsCompleted < restarts,
      runsCompleted: best.runsCompleted,
      seed,
      counts: { ...counts, coversUsed: best.roster.covers.length },
      issuesBySeverity: groupIssues(issues),
      baselineScore: best.baselineScore,
      bestScore: best.bestScore,
      fairness,
      notes: best.roster.notes,
    });
  } catch (err) {
    const mapped = mapRpcError(err instanceof Error ? err.message : String(err));
    return fail(requestId, startMs, mapped.code, mapped.message, mapped.details);
  }
}

// ---------- 3.2 validate ----------
export async function handleValidate(
  client: SupabaseClient,
  req: ValidateRequest,
  requestId: string = crypto.randomUUID(),
): Promise<HandlerResult<ValidateResponse>> {
  const startMs = Date.now();
  if (!req || typeof req.rosterId !== 'string' || !req.rosterId.trim()) {
    return fail(requestId, startMs, 'BAD_INPUT', 'rosterId is required.');
  }

  try {
    const [data, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, req.rosterId, req.version),
      loadCompOffCredits(client),
    ]);
    if (!loaded) {
      return fail(requestId, startMs, 'NOT_FOUND', `Roster ${req.rosterId}${req.version ? ` v${req.version}` : ''} not found.`);
    }

    const { history } = await loadCarryInHistoryFromDb(client, data, loaded.record.month);
    const includeSuggestions = req.includeSuggestions ?? true;
    const vOpts = { history, creditLedger, includeSuggestions };

    const baseReplayed = replayRoster(data, loaded.managed, vOpts);
    const baseIssues = req.version !== undefined && loaded.versionSnapshot
      ? validate(data, loaded.versionSnapshot, vOpts)
      : baseReplayed.issues;

    if (!req.proposedEdits?.length) {
      const counts = countIssues(baseIssues);
      return ok(requestId, startMs, {
        rosterId: loaded.record.id,
        version: loaded.activeVersion,
        publishable: counts.errors === 0,
        counts,
        issues: baseIssues,
      });
    }

    // Dry-run mode: apply proposed edits to an in-memory copy (never saves)
    let curManaged = loaded.managed;
    for (const ch of req.proposedEdits) {
      const step = addRosterChange(data, curManaged, ch, { history, creditLedger, includeSuggestions: false });
      curManaged = step.managed;
    }
    const afterReplayed = replayRoster(data, curManaged, vOpts);
    const counts = countIssues(afterReplayed.issues);

    return ok(requestId, startMs, {
      rosterId: loaded.record.id,
      version: loaded.activeVersion,
      publishable: counts.errors === 0,
      counts,
      issues: afterReplayed.issues,
      ...(req.compareToCurrent
        ? {
            diff: {
              newIssues: afterReplayed.issues.filter(i => !baseIssues.some(b => b.id === i.id)),
              resolvedIssues: baseIssues.filter(b => !afterReplayed.issues.some(a => a.id === b.id)),
            },
          }
        : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fail(requestId, startMs, 'INTERNAL', msg);
  }
}

// ---------- 3.3 apply-change ----------
export async function handleApplyChange(
  client: SupabaseClient,
  req: ApplyChangeRequest,
  requestId: string = req?.requestId || crypto.randomUUID(),
): Promise<HandlerResult<ApplyChangeResponse>> {
  const startMs = Date.now();
  if (!req || !req.rosterId || !Number.isInteger(req.baseVersion) || req.baseVersion < 1 || !req.requestId || !req.action) {
    return fail(requestId, startMs, 'BAD_INPUT', 'rosterId, baseVersion (>=1), requestId, and action are required.');
  }

  try {
    const [data, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, req.rosterId),
      loadCompOffCredits(client),
    ]);
    if (!loaded) return fail(requestId, startMs, 'NOT_FOUND', `Roster ${req.rosterId} not found.`);
    if (loaded.record.status === 'ARCHIVED') {
      return fail(requestId, startMs, 'PUBLISHED_LOCKED', 'Archived roster cannot be modified.');
    }

    // Check idempotency BEFORE version conflict so duplicate retries return cleanly
    const { data: existingVer } = await client
      .from('roster_versions')
      .select('version,snapshot')
      .eq('roster_id', req.rosterId)
      .eq('request_id', req.requestId)
      .maybeSingle();

    const { history } = await loadCarryInHistoryFromDb(client, data, loaded.record.month);
    const vOpts = { history, creditLedger, includeSuggestions: true };

    if (existingVer) {
      const snap = existingVer.snapshot as Roster;
      const iss = validate(data, snap, vOpts);
      const counts = countIssues(iss);
      return ok(requestId, startMs, {
        rosterId: req.rosterId,
        version: Number(existingVer.version),
        changeId: null,
        idempotent: true,
        publishable: counts.errors === 0,
        status: loaded.record.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT',
        counts,
        newIssues: [],
        resolvedIssues: [],
        remainingIssues: iss,
        ripple: [],
        droppedCovers: [],
        restoredCovers: [],
        unrestoredCovers: [],
      });
    }

    if (loaded.record.status === 'PUBLISHED' && !req.reason?.trim()) {
      return fail(requestId, startMs, 'BAD_INPUT', 'A reason is required when modifying a published roster.');
    }

    if (req.baseVersion !== loaded.activeVersion) {
      return fail(
        requestId,
        startMs,
        'VERSION_CONFLICT',
        `Stale baseVersion v${req.baseVersion}; latest version is v${loaded.activeVersion}.`,
        { latestVersion: loaded.activeVersion },
      );
    }

    const before = replayRoster(data, loaded.managed, vOpts);
    const monthSet = new Set(monthDates(loaded.record.month));
    const empExists = (id: string) => data.employees.some(e => e.id === id);

    let afterData = before.data;
    let afterRoster = before.roster;
    let afterIssues = before.issues;
    let droppedCovers: Cover[] = [];
    let restoredCovers: Cover[] = [];
    let unrestoredCovers: { cover: Cover; reason: string }[] = [];
    let rpcMode: 'ADD' | 'DEACTIVATE' | 'PUBLISH' = 'ADD';
    let targetChangeId: string | undefined;
    let changeType: 'LEAVE' | 'MANUAL_EDIT' | 'APPLIED_SUGGESTION' | undefined;
    let changePayload: unknown;
    let leaveUpsert: { employee_id: string; date: string; type: string } | null = null;
    let leaveDelete: { employee_id: string; date: string } | null = null;
    let auditAction = 'APPLY_CHANGE';

    if (req.action.kind === 'ADD_LEAVE') {
      const empId = req.action.employeeId;
      const datesToApply = req.action.dates?.length ? req.action.dates : req.action.date ? [req.action.date] : [];
      if (!empExists(empId)) {
        return fail(requestId, startMs, 'BAD_INPUT', `Unknown employee ${empId}.`);
      }
      if (!datesToApply.length || datesToApply.some(d => !monthSet.has(d))) {
        return fail(requestId, startMs, 'BAD_INPUT', `All leave dates must fall within ${loaded.record.month}.`);
      }
      if (datesToApply.some(d => before.data.leaves.some(l => l.employeeId === empId && l.date === d))) {
        return fail(requestId, startMs, 'BAD_INPUT', `Employee already has leave recorded on one of the requested dates.`);
      }
      if (datesToApply.length > 1) {
        return fail(requestId, startMs, 'BAD_INPUT', 'Submit one date per ADD_LEAVE request so each leave links 1:1 to a change record.');
      }
      const d = datesToApply[0];
      const ch: RosterChange = {
        id: req.requestId,
        type: 'LEAVE',
        leave: { employeeId: req.action.employeeId, date: d, type: req.action.leaveType },
        reason: req.reason,
      };
      const step = addRosterChange(data, loaded.managed, ch, vOpts);
      afterData = step.data;
      afterRoster = step.roster;
      afterIssues = step.issues;
      droppedCovers = step.droppedCovers;
      rpcMode = 'ADD';
      changeType = 'LEAVE';
      changePayload = { ...ch, droppedCovers };
      leaveUpsert = { employee_id: req.action.employeeId, date: d, type: req.action.leaveType };
      auditAction = 'ADD_LEAVE';
    } else if (req.action.kind === 'REMOVE_LEAVE') {
      const act = req.action;
      const target = act.changeId
        ? loaded.managed.changes.find(c => c.id === act.changeId && c.type === 'LEAVE')
        : loaded.managed.changes.find(
            c => c.type === 'LEAVE' && c.leave.employeeId === act.employeeId && c.leave.date === act.date,
          );
      if (!target || target.type !== 'LEAVE') {
        return fail(requestId, startMs, 'NOT_FOUND', 'Active leave change not found on this roster.');
      }
      const dataWithoutLeave = {
        ...data,
        leaves: data.leaves.filter(l => !(l.employeeId === target.leave.employeeId && l.date === target.leave.date)),
      };
      const rem = removeRosterChange(dataWithoutLeave, loaded.managed, target.id, vOpts);
      afterData = rem.data;
      afterRoster = rem.roster;
      afterIssues = rem.issues;
      restoredCovers = rem.restoredCovers;
      unrestoredCovers = rem.unrestoredCovers;
      rpcMode = 'DEACTIVATE';
      targetChangeId = target.id;
      leaveDelete = { employee_id: target.leave.employeeId, date: target.leave.date };
      auditAction = 'REMOVE_LEAVE';
    } else if (req.action.kind === 'REVERT_CHANGE') {
      const act = req.action;
      const target = loaded.managed.changes.find(c => c.id === act.changeId);
      if (!target) {
        return fail(requestId, startMs, 'NOT_FOUND', 'Active change not found on this roster.');
      }
      const dataForRevert =
        target.type === 'LEAVE'
          ? {
              ...data,
              leaves: data.leaves.filter(l => !(l.employeeId === target.leave.employeeId && l.date === target.leave.date)),
            }
          : data;
      const rem = removeRosterChange(dataForRevert, loaded.managed, target.id, vOpts);
      afterData = rem.data;
      afterRoster = rem.roster;
      afterIssues = rem.issues;
      restoredCovers = rem.restoredCovers;
      unrestoredCovers = rem.unrestoredCovers;
      rpcMode = 'DEACTIVATE';
      targetChangeId = target.id;
      if (target.type === 'LEAVE') {
        leaveDelete = { employee_id: target.leave.employeeId, date: target.leave.date };
      }
      auditAction = `REVERT:${target.type}`;
    } else if (req.action.kind === 'MANUAL_EDIT') {
      const a = req.action;
      if (!empExists(a.employeeId)) {
        return fail(requestId, startMs, 'BAD_INPUT', `Unknown employee ${a.employeeId}.`);
      }
      const kind = a.editKind ?? 'SET_STATUS';
      if (kind === 'SET_STATUS' && (!a.date || !monthSet.has(a.date) || !a.status)) {
        return fail(requestId, startMs, 'BAD_INPUT', 'SET_STATUS requires a valid date in the month and status.');
      }
      if ((kind === 'ADD_COVER' || kind === 'REMOVE_COVER') && (!a.cover || !monthSet.has(a.cover.date))) {
        return fail(requestId, startMs, 'BAD_INPUT', `${kind} requires a cover with date in ${loaded.record.month}.`);
      }
      if (kind === 'SWAP_OFF' && (!a.swap || !monthSet.has(a.swap.from) || !monthSet.has(a.swap.to))) {
        return fail(requestId, startMs, 'BAD_INPUT', 'SWAP_OFF requires valid from/to dates in the month.');
      }
      const ch: RosterChange = {
        id: req.requestId,
        type: 'MANUAL_EDIT',
        editKind: kind,
        employeeId: a.employeeId,
        date: a.date,
        status: a.status,
        cover: a.cover,
        swap: a.swap,
        reason: req.reason,
      };
      const step = addRosterChange(data, loaded.managed, ch, vOpts);
      afterData = step.data;
      afterRoster = step.roster;
      afterIssues = step.issues;
      droppedCovers = step.droppedCovers;
      rpcMode = 'ADD';
      changeType = 'MANUAL_EDIT';
      changePayload = { ...ch, droppedCovers };
      auditAction = `MANUAL_EDIT:${kind}`;
    } else if (req.action.kind === 'APPLY_SUGGESTION') {
      const targetId = req.action.suggestionId;
      const sg = before.issues.flatMap(i => i.suggestions ?? []).find(s => s.id === targetId);
      if (!sg) {
        return fail(
          requestId,
          startMs,
          'VERSION_CONFLICT',
          `Suggestion "${targetId}" is no longer available on version v${loaded.activeVersion}.`,
          { latestVersion: loaded.activeVersion },
        );
      }
      const ch: RosterChange = {
        id: req.requestId,
        type: 'SUGGESTION',
        suggestion: sg,
        reason: req.reason,
      };
      const step = addRosterChange(data, loaded.managed, ch, vOpts);
      afterData = step.data;
      afterRoster = step.roster;
      afterIssues = step.issues;
      droppedCovers = step.droppedCovers;
      rpcMode = 'ADD';
      changeType = 'APPLIED_SUGGESTION';
      changePayload = { ...ch, droppedCovers };
      auditAction = 'APPLY_SUGGESTION';
    } else if (req.action.kind === 'PUBLISH') {
      if (loaded.record.status === 'DRAFT') {
        const { data: staleRow } = await client.from('rosters').select('stale_since').eq('id', req.rosterId).maybeSingle();
        if (staleRow?.stale_since) {
          return fail(requestId, startMs, 'INFEASIBLE_REQUEST', 'Roster is stale because master data changed. Regenerate or re-validate before publishing.');
        }
      }
      const errCount = before.issues.filter(i => i.severity === 'ERROR').length;
      if (errCount > 0) {
        return fail(requestId, startMs, 'INFEASIBLE_REQUEST', `Cannot publish roster with ${errCount} error(s).`);
      }
      rpcMode = 'PUBLISH';
      auditAction = 'PUBLISH';
    }

    const beforeCounts = countIssues(before.issues);
    const afterCounts = countIssues(afterIssues);
    const rec = reconcileCompOffCredits(afterData, afterRoster, creditLedger);
    const cleared: { employee_id: string; used_date: string }[] = [];
    if (req.action.kind === 'REMOVE_LEAVE' && leaveDelete) {
      cleared.push({ employee_id: leaveDelete.employee_id, used_date: leaveDelete.date });
    }

    const rpcRes = await applyChangeViaRpc(client, {
      rosterId: req.rosterId,
      expectedVersion: req.baseVersion,
      actionMode: rpcMode,
      requestId: req.requestId,
      changeId: targetChangeId,
      changeType,
      changePayload,
      reason: req.reason,
      snapshot: afterRoster,
      errorCount: afterCounts.errors,
      warningCount: afterCounts.warnings,
      actor: req.actor ?? 'manager',
      auditAction,
      beforeSummary: beforeCounts,
      afterSummary: afterCounts,
      leaveUpsert,
      leaveDelete,
      creditsEarned: rec.earnedThisMonth.map(cr => ({
        id: cr.id,
        employee_id: cr.employeeId,
        earned_date: cr.earnedDate,
        expiry_date: cr.expiryDate,
        used_date: rec.updatedLedger.find(u => u.employeeId === cr.employeeId && u.earnedDate === cr.earnedDate)?.usedDate ?? null,
        reason: cr.reason ?? null,
      })),
      creditsUsed: rec.usedCredits
        .filter(u => u.credit && !u.credit.earnedDate.startsWith(loaded.record.month))
        .map(u => ({ employee_id: u.credit!.employeeId, earned_date: u.credit!.earnedDate, used_date: u.date })),
      creditsCleared: cleared,
    });

    const newStatus = req.action.kind === 'PUBLISH' || loaded.record.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT';
    return ok(requestId, startMs, {
      rosterId: req.rosterId,
      version: rpcRes.version,
      changeId: rpcRes.changeId,
      idempotent: rpcRes.idempotent,
      publishable: afterCounts.errors === 0,
      status: newStatus,
      counts: afterCounts,
      newIssues: afterIssues.filter(i => !before.issues.some(b => b.id === i.id)),
      resolvedIssues: before.issues.filter(b => !afterIssues.some(a => a.id === b.id)),
      remainingIssues: afterIssues,
      ripple: computeRipple(afterData, before.roster, afterRoster),
      droppedCovers,
      restoredCovers,
      unrestoredCovers,
    });
  } catch (err) {
    const mapped = mapRpcError(err instanceof Error ? err.message : String(err));
    return fail(requestId, startMs, mapped.code, mapped.message, mapped.details);
  }
}

// ---------- 3.4 whatif (strictly read-only, zero DB writes) ----------
export async function handleWhatIf(
  client: SupabaseClient,
  req: WhatIfRequest,
  requestId: string = crypto.randomUUID(),
): Promise<HandlerResult<WhatIfResponse>> {
  const startMs = Date.now();
  if (!req || !req.rosterId) {
    return fail(requestId, startMs, 'BAD_INPUT', 'rosterId is required.');
  }

  try {
    const [data, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, req.rosterId, req.version),
      loadCompOffCredits(client),
    ]);
    if (!loaded) return fail(requestId, startMs, 'NOT_FOUND', `Roster ${req.rosterId} not found.`);

    const { history } = await loadCarryInHistoryFromDb(client, data, loaded.record.month);
    const vOpts = { history, creditLedger, includeSuggestions: true };
    const before = replayRoster(data, loaded.managed, vOpts);

    // Clone dataset and apply hypothetical brand/employee configuration edits
    const simData: Dataset = structuredClone(data);
    for (const bu of req.brandUpdates ?? []) {
      const p = simData.processes.find(x => x.id === bu.processId);
      if (!p) return fail(requestId, startMs, 'BAD_INPUT', `Unknown process ${bu.processId}.`);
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
    let regenerated = false;

    if (req.regenerate) {
      regenerated = true;
      const regen = generateBestRoster(simData, loaded.record.month, {
        seed: loaded.record.seed ?? 42,
        restarts: 10,
        timeLimitMs: Math.min(2000, Math.max(300, req.timeBudgetMs ?? 1000)),
        history,
        creditLedger,
      });
      afterRoster = regen.roster;
      afterIssues = validate(simData, afterRoster, vOpts);
    } else {
      let curManaged = loaded.managed;
      for (const ch of req.changes ?? []) {
        const step = addRosterChange(simData, curManaged, ch, { history, creditLedger, includeSuggestions: false });
        curManaged = step.managed;
      }
      const replayed = replayRoster(simData, curManaged, vOpts);
      afterData = replayed.data;
      afterRoster = replayed.roster;
      afterIssues = replayed.issues;
    }

    const dates = monthDates(loaded.record.month);
    const cellChanges: CellDiff[] = [];
    const beforeCtx = new Ctx(before.data);
    for (const e of data.employees) {
      for (const d of dates) {
        const from = before.roster.entries[e.id]?.[d];
        const to = afterRoster.entries[e.id]?.[d];
        if (from && to && from !== to) {
          cellChanges.push({ employeeId: e.id, employeeName: beforeCtx.name(e.id), date: d, from, to });
        }
      }
    }

    const afterCtx = new Ctx(afterData);
    const coverageDiff: CoverageDiffItem[] = [];
    for (const d of dates) {
      for (const p of afterData.processes) {
        const bReq = beforeCtx.required(beforeCtx.procById.get(p.id)!, d);
        const aReq = afterCtx.required(p, d);
        const bHave = working(beforeCtx, before.roster, p.id, d);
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

    const hasConfigEdits = Boolean(req.brandUpdates?.length || req.employeeUpdates?.removeEmployeeIds?.length || req.employeeUpdates?.reassign?.length || req.regenerate);
    const promotePayload: Omit<ApplyChangeRequest, 'requestId'>[] | undefined =
      !hasConfigEdits && req.changes?.length
        ? req.changes
            .map((ch): Omit<ApplyChangeRequest, 'requestId'> | null => {
              if (ch.type === 'LEAVE') {
                return {
                  rosterId: req.rosterId,
                  baseVersion: loaded.activeVersion,
                  reason: ch.reason ?? 'Promoted from What-If scenario',
                  action: { kind: 'ADD_LEAVE', employeeId: ch.leave.employeeId, date: ch.leave.date, leaveType: ch.leave.type },
                };
              }
              if (ch.type === 'MANUAL_EDIT') {
                return {
                  rosterId: req.rosterId,
                  baseVersion: loaded.activeVersion,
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
              if (ch.type === 'SUGGESTION') {
                return {
                  rosterId: req.rosterId,
                  baseVersion: loaded.activeVersion,
                  reason: ch.reason ?? 'Promoted from What-If scenario',
                  action: { kind: 'APPLY_SUGGESTION', suggestionId: ch.suggestion.id },
                };
              }
              return null;
            })
            .filter((x): x is Omit<ApplyChangeRequest, 'requestId'> => x !== null)
        : undefined;

    return ok(requestId, startMs, {
      rosterId: req.rosterId,
      version: loaded.activeVersion,
      regenerated,
      beforeCounts: countIssues(before.issues),
      afterCounts: countIssues(afterIssues),
      newIssues: afterIssues.filter(i => !before.issues.some(b => b.id === i.id)),
      resolvedIssues: before.issues.filter(b => !afterIssues.some(a => a.id === b.id)),
      cellChanges,
      coverageDiff,
      fairnessBefore: computeFairnessStats(before.data, before.roster, { history, creditLedger }),
      fairnessAfter: computeFairnessStats(afterData, afterRoster, { history, creditLedger }),
      ...(promotePayload ? { promotePayload } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fail(requestId, startMs, 'INTERNAL', msg);
  }
}
