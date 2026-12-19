import type { SupabaseClient } from '@supabase/supabase-js';
import {
  extractCarryInHistory,
  reconcileCompOffCredits,
  replayRoster,
  type CalendarType,
  type CompOffCredit,
  type Cover,
  type Dataset,
  type Leave,
  type ManagedRoster,
  type MonthHistory,
  type Process,
  type Roster,
  type RosterChange,
  type Settings,
  type Status,
} from './engine.ts';

export interface DbRosterRecord {
  id: string;
  month: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  seed: number | null;
  settings: Settings;
  notes: string[];
  prevRosterId: string | null;
  createdAt: string;
  latestVersion?: number;
}

function parseWeekdayMap(raw: unknown): Partial<Record<number, number>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (!entries.length) return undefined;
  const out: Partial<Record<number, number>> = {};
  for (const [k, v] of entries) out[Number(k)] = Number(v);
  return out;
}

function prevMonthStr(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 2, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function loadDataset(client: SupabaseClient): Promise<Dataset> {
  const [podsRes, empRes, brandRes, procRes, assignRes, holRes, leaveRes, setRes] = await Promise.all([
    client.from('pods').select('id,name,lead_id,active').order('id'),
    client.from('employees').select('id,name,pod_id,is_lead,preferred_off,fixed_weekly_off,active').order('id'),
    client.from('brands').select('id,name,active').order('id'),
    client.from('processes').select('id,brand_id,name,calendar,min_staff,min_staff_by_weekday,active').order('id'),
    client.from('assignments').select('employee_id,process_id').order('employee_id').order('process_id'),
    client.from('holidays').select('date,name').order('date'),
    client.from('leaves').select('employee_id,date,type').order('date').order('employee_id'),
    client.from('settings').select('key,value'),
  ]);

  for (const res of [podsRes, empRes, brandRes, procRes, assignRes, holRes, leaveRes, setRes]) {
    if (res.error) throw new Error(`loadDataset failed: ${res.error.message}`);
  }

  const settingsMap = new Map<string, unknown>((setRes.data ?? []).map(r => [r.key as string, r.value]));
  const settings: Settings = {
    weeklyOffs: Number(settingsMap.get('weeklyOffs') ?? 1),
    maxConsecutive: Number(settingsMap.get('maxConsecutive') ?? 6),
    leadsCountForCoverage: Boolean(settingsMap.get('leadsCountForCoverage') ?? false),
    maxCoversPerDay: Number(settingsMap.get('maxCoversPerDay') ?? 1),
    maxCoversPerWeek: Number(settingsMap.get('maxCoversPerWeek') ?? 2),
    coverScope: (settingsMap.get('coverScope') as Settings['coverScope']) ?? 'POD',
    minDaysForQuota: Number(settingsMap.get('minDaysForQuota') ?? 5),
    soleOwnerWarnAt: Number(settingsMap.get('soleOwnerWarnAt') ?? 4),
    compOffPolicy: (settingsMap.get('compOffPolicy') as Settings['compOffPolicy']) ?? 'MANUAL',
    compOffEarnOnHoliday: Boolean(settingsMap.get('compOffEarnOnHoliday') ?? true),
    compOffExpiryDays: Number(settingsMap.get('compOffExpiryDays') ?? 30),
  };

  const processes: Process[] = (procRes.data ?? []).map(p => {
    const byWd = parseWeekdayMap(p.min_staff_by_weekday);
    return {
      id: p.id as string,
      brandId: p.brand_id as string,
      name: p.name as string,
      calendar: p.calendar as CalendarType,
      minStaff: Number(p.min_staff),
      ...(byWd ? { minStaffByWeekday: byWd } : {}),
      ...(p.active === false ? { active: false } : {}),
    };
  });

  return {
    pods: (podsRes.data ?? []).map(p => ({
      id: p.id as string,
      name: p.name as string,
      leadId: (p.lead_id as string | null) ?? '',
      ...(p.active === false ? { active: false } : {}),
    })),
    employees: (empRes.data ?? []).map(e => ({
      id: e.id as string,
      name: e.name as string,
      podId: e.pod_id as string,
      isLead: Boolean(e.is_lead),
      preferredOff: e.preferred_off === null || e.preferred_off === undefined ? undefined : Number(e.preferred_off),
      ...(e.fixed_weekly_off !== null && e.fixed_weekly_off !== undefined ? { fixedWeeklyOff: Number(e.fixed_weekly_off) } : {}),
      ...(e.active === false ? { active: false } : {}),
    })),
    brands: (brandRes.data ?? []).map(b => ({
      id: b.id as string,
      name: b.name as string,
      ...(b.active === false ? { active: false } : {}),
    })),
    processes,
    assignments: (assignRes.data ?? []).map(a => ({
      employeeId: a.employee_id as string,
      processId: a.process_id as string,
    })),
    holidays: (holRes.data ?? []).map(h => ({ date: h.date as string, name: h.name as string })),
    leaves: (leaveRes.data ?? []).map(l => ({
      employeeId: l.employee_id as string,
      date: l.date as string,
      type: l.type as Leave['type'],
    })),
    settings,
  };
}

export async function loadCompOffCredits(client: SupabaseClient): Promise<CompOffCredit[]> {
  const { data, error } = await client
    .from('comp_off_credits')
    .select('id,employee_id,earned_date,expiry_date,used_date,reason')
    .order('earned_date');
  if (error) throw new Error(`loadCompOffCredits failed: ${error.message}`);
  return (data ?? []).map(r => ({
    id: r.id as string,
    employeeId: r.employee_id as string,
    earnedDate: r.earned_date as string,
    expiryDate: r.expiry_date as string,
    usedDate: (r.used_date as string | null) ?? undefined,
    reason: (r.reason as string | null) ?? undefined,
  }));
}

export async function loadRoster(
  client: SupabaseClient,
  rosterId: string,
  version?: number,
): Promise<{ record: DbRosterRecord; managed: ManagedRoster; versionSnapshot?: Roster; activeVersion: number } | null> {
  const [rRes, cRes, chRes, vRes] = await Promise.all([
    client.from('rosters').select('id,month,status,seed,settings,notes,prev_roster_id,created_at').eq('id', rosterId).maybeSingle(),
    client.from('roster_covers').select('employee_id,process_id,date').eq('roster_id', rosterId),
    client.from('roster_changes').select('id,seq,type,payload,reason,created_at').eq('roster_id', rosterId).eq('active', true).order('seq'),
    version !== undefined
      ? client.from('roster_versions').select('version,snapshot').eq('roster_id', rosterId).eq('version', version).maybeSingle()
      : client.from('roster_versions').select('version,snapshot').eq('roster_id', rosterId).order('version', { ascending: false }).limit(1).maybeSingle(),
  ]);

  if (rRes.error) throw new Error(`loadRoster failed: ${rRes.error.message}`);
  if (!rRes.data) return null;
  for (const res of [cRes, chRes, vRes]) if (res.error) throw new Error(`loadRoster child failed: ${res.error.message}`);
  if (version !== undefined && !vRes.data) return null;

  const entries: Record<string, Record<string, Status>> = {};
  for (let from = 0; ; from += 1000) {
    const eRes = await client
      .from('roster_entries')
      .select('employee_id,date,status')
      .eq('roster_id', rosterId)
      .order('employee_id')
      .order('date')
      .range(from, from + 999);
    if (eRes.error) throw new Error(`loadRoster entries failed: ${eRes.error.message}`);
    const rows = eRes.data ?? [];
    for (const row of rows) {
      const eid = row.employee_id as string;
      if (!entries[eid]) entries[eid] = {};
      entries[eid][row.date as string] = row.status as Status;
    }
    if (rows.length < 1000) break;
  }

  const covers: Cover[] = (cRes.data ?? []).map(cv => ({
    employeeId: cv.employee_id as string,
    processId: cv.process_id as string,
    date: cv.date as string,
  }));

  const base: Roster = {
    month: rRes.data.month as string,
    entries,
    covers,
    notes: Array.isArray(rRes.data.notes) ? (rRes.data.notes as string[]) : [],
    ...(rRes.data.seed !== null ? { meta: { seed: Number(rRes.data.seed) } } : {}),
  };

  const changes: RosterChange[] = (chRes.data ?? []).map(ch => {
    const payload = ch.payload as Record<string, unknown>;
    const rawType = ch.type as string;
    const type = rawType === 'APPLIED_SUGGESTION' ? 'SUGGESTION' : (rawType as RosterChange['type']);
    return { ...(payload as object), id: ch.id as string, type, reason: (ch.reason as string | null) ?? undefined, createdAt: ch.created_at as string } as RosterChange;
  });

  const activeVersion = vRes.data ? Number(vRes.data.version) : 1;
  return {
    record: {
      id: rRes.data.id as string,
      month: rRes.data.month as string,
      status: rRes.data.status as 'DRAFT' | 'PUBLISHED' | 'ARCHIVED',
      seed: rRes.data.seed === null ? null : Number(rRes.data.seed),
      settings: rRes.data.settings as Settings,
      notes: base.notes,
      prevRosterId: (rRes.data.prev_roster_id as string | null) ?? null,
      createdAt: rRes.data.created_at as string,
      latestVersion: activeVersion,
    },
    managed: { base, changes },
    versionSnapshot: vRes.data?.snapshot as Roster | undefined,
    activeVersion,
  };
}

export async function loadCarryInHistoryFromDb(
  client: SupabaseClient,
  data: Dataset,
  month: string,
): Promise<{ history?: MonthHistory; prevRosterId?: string }> {
  const prevMonth = prevMonthStr(month);
  const { data: prevRow, error } = await client
    .from('rosters')
    .select('id')
    .eq('month', prevMonth)
    .eq('status', 'PUBLISHED')
    .maybeSingle();
  if (error) throw new Error(`loadCarryInHistoryFromDb failed: ${error.message}`);
  if (!prevRow) return {};

  const loaded = await loadRoster(client, prevRow.id as string);
  if (!loaded) return {};
  const replayed = replayRoster(data, loaded.managed);
  return {
    history: extractCarryInHistory(replayed.roster, 6),
    prevRosterId: prevRow.id as string,
  };
}

export interface SaveRosterParams {
  data: Dataset;
  base: Roster;
  changes?: RosterChange[];
  status?: 'DRAFT' | 'PUBLISHED';
  seed?: number;
  prevRosterId?: string | null;
  reason?: string;
  actor?: string;
  history?: MonthHistory;
  creditLedger?: CompOffCredit[];
}

export async function saveRoster(client: SupabaseClient, params: SaveRosterParams): Promise<{ rosterId: string; version: number }> {
  const {
    data,
    base,
    changes = [],
    status = 'DRAFT',
    seed = base.meta?.seed ?? null,
    prevRosterId = null,
    reason = 'Initial generation',
    actor = 'manager',
    history,
    creditLedger,
  } = params;

  const managed: ManagedRoster = { base, changes };
  const replayed = replayRoster(data, managed, { history, creditLedger });
  const errors = replayed.issues.filter(i => i.severity === 'ERROR').length;
  const warnings = replayed.issues.filter(i => i.severity === 'WARNING').length;

  if (status === 'PUBLISHED' && errors > 0) {
    throw new Error(`Cannot save PUBLISHED roster with ${errors} validation error(s).`);
  }

  const { data: rInsert, error: rErr } = await client
    .from('rosters')
    .insert({
      month: base.month,
      status,
      seed,
      settings: data.settings,
      notes: base.notes,
      prev_roster_id: prevRosterId,
    })
    .select('id')
    .single();
  if (rErr || !rInsert) throw new Error(`saveRoster rosters insert failed: ${rErr?.message}`);
  const rosterId = rInsert.id as string;

  const entryRows: { roster_id: string; employee_id: string; date: string; status: Status; locked: boolean }[] = [];
  for (const [employee_id, byDate] of Object.entries(base.entries)) {
    for (const [date, st] of Object.entries(byDate)) {
      entryRows.push({ roster_id: rosterId, employee_id, date, status: st, locked: false });
    }
  }
  for (let i = 0; i < entryRows.length; i += 500) {
    const { error } = await client.from('roster_entries').insert(entryRows.slice(i, i + 500));
    if (error) throw new Error(`saveRoster entries insert failed: ${error.message}`);
  }

  if (base.covers.length) {
    const coverRows = base.covers.map(cv => ({
      roster_id: rosterId,
      employee_id: cv.employeeId,
      process_id: cv.processId,
      date: cv.date,
    }));
    const { error } = await client.from('roster_covers').insert(coverRows);
    if (error) throw new Error(`saveRoster covers insert failed: ${error.message}`);
  }

  if (changes.length) {
    const changeRows = changes.map((ch, idx) => ({
      roster_id: rosterId,
      seq: idx + 1,
      type: ch.type === 'SUGGESTION' ? 'APPLIED_SUGGESTION' : ch.type,
      payload: ch,
      reason: ch.reason ?? null,
      active: true,
    }));
    const { error } = await client.from('roster_changes').insert(changeRows);
    if (error) throw new Error(`saveRoster changes insert failed: ${error.message}`);
  }

  const { error: vErr } = await client.from('roster_versions').insert({
    roster_id: rosterId,
    version: 1,
    reason,
    snapshot: replayed.roster,
    error_count: errors,
    warning_count: warnings,
    created_by: actor,
  });
  if (vErr) throw new Error(`saveRoster version insert failed: ${vErr.message}`);

  const { error: aErr } = await client.from('roster_audit_log').insert({
    roster_id: rosterId,
    action: status === 'PUBLISHED' ? 'GENERATE_AND_PUBLISH' : 'GENERATE_DRAFT',
    actor,
    before_summary: null,
    after_summary: { month: base.month, status, errors, warnings, covers: replayed.roster.covers.length },
  });
  if (aErr) throw new Error(`saveRoster audit insert failed: ${aErr.message}`);

  // Persist earned/used comp-off credits without overwriting prior source_roster_id
  const rec = reconcileCompOffCredits(data, replayed.roster, creditLedger ?? []);
  if (rec.earnedThisMonth.length) {
    const earnedRows = rec.earnedThisMonth.map(cr => ({
      id: cr.id,
      employee_id: cr.employeeId,
      earned_date: cr.earnedDate,
      expiry_date: cr.expiryDate,
      used_date: rec.updatedLedger.find(u => u.employeeId === cr.employeeId && u.earnedDate === cr.earnedDate)?.usedDate ?? null,
      reason: cr.reason ?? null,
      source_roster_id: rosterId,
    }));
    const { error: crErr } = await client
      .from('comp_off_credits')
      .upsert(earnedRows, { onConflict: 'employee_id,earned_date' });
    if (crErr) throw new Error(`saveRoster earned comp_off_credits upsert failed: ${crErr.message}`);
  }
  for (const u of rec.usedCredits) {
    if (!u.credit || u.credit.earnedDate.startsWith(base.month)) continue;
    const { error: uErr } = await client
      .from('comp_off_credits')
      .update({ used_date: u.date })
      .eq('employee_id', u.credit.employeeId)
      .eq('earned_date', u.credit.earnedDate);
    if (uErr) throw new Error(`saveRoster used comp_off_credits update failed: ${uErr.message}`);
  }

  return { rosterId, version: 1 };
}

export async function saveRosterViaRpc(client: SupabaseClient, params: SaveRosterParams & { requestId?: string }): Promise<{ rosterId: string; version: number }> {
  const {
    data,
    base,
    changes = [],
    status = 'DRAFT',
    seed = base.meta?.seed ?? null,
    prevRosterId = null,
    reason = 'Initial generation',
    actor = 'manager',
    history,
    creditLedger,
    requestId,
  } = params;

  const managed: ManagedRoster = { base, changes };
  const replayed = replayRoster(data, managed, { history, creditLedger });
  const errors = replayed.issues.filter(i => i.severity === 'ERROR').length;
  const warnings = replayed.issues.filter(i => i.severity === 'WARNING').length;
  const rec = reconcileCompOffCredits(data, replayed.roster, creditLedger ?? []);

  const entries: { employee_id: string; date: string; status: Status; locked: boolean }[] = [];
  for (const [employee_id, byDate] of Object.entries(base.entries)) {
    for (const [date, st] of Object.entries(byDate)) entries.push({ employee_id, date, status: st, locked: false });
  }

  const payload = {
    month: base.month,
    status,
    seed,
    settings: data.settings,
    notes: base.notes,
    prev_roster_id: prevRosterId,
    entries,
    covers: base.covers.map(cv => ({ employee_id: cv.employeeId, process_id: cv.processId, date: cv.date })),
    snapshot: replayed.roster,
    error_count: errors,
    warning_count: warnings,
    reason,
    request_id: requestId ?? null,
    actor,
    credits_earned: rec.earnedThisMonth.map(cr => ({
      id: cr.id,
      employee_id: cr.employeeId,
      earned_date: cr.earnedDate,
      expiry_date: cr.expiryDate,
      used_date: rec.updatedLedger.find(u => u.employeeId === cr.employeeId && u.earnedDate === cr.earnedDate)?.usedDate ?? null,
      reason: cr.reason ?? null,
    })),
    credits_used: rec.usedCredits
      .filter(u => u.credit && !u.credit.earnedDate.startsWith(base.month))
      .map(u => ({ employee_id: u.credit!.employeeId, earned_date: u.credit!.earnedDate, used_date: u.date })),
  };

  const { data: res, error } = await client.rpc('rpc_generate_roster', { payload });
  if (error) throw new Error(error.message);
  return { rosterId: res.roster_id as string, version: Number(res.version) };
}

export interface RpcApplyChangeParams {
  rosterId: string;
  expectedVersion: number;
  actionMode: 'ADD' | 'DEACTIVATE' | 'PUBLISH';
  requestId: string;
  changeId?: string;
  changeType?: 'LEAVE' | 'MANUAL_EDIT' | 'APPLIED_SUGGESTION';
  changePayload?: unknown;
  reason: string;
  snapshot: Roster;
  errorCount: number;
  warningCount: number;
  actor: string;
  auditAction: string;
  beforeSummary: unknown;
  afterSummary: unknown;
  leaveUpsert?: { employee_id: string; date: string; type: string } | null;
  leaveDelete?: { employee_id: string; date: string } | null;
  creditsEarned?: { id: string; employee_id: string; earned_date: string; expiry_date: string; used_date: string | null; reason: string | null }[];
  creditsUsed?: { employee_id: string; earned_date: string; used_date: string }[];
  creditsCleared?: { employee_id: string; used_date: string }[];
}

export async function applyChangeViaRpc(client: SupabaseClient, p: RpcApplyChangeParams): Promise<{
  rosterId: string;
  version: number;
  changeId: string | null;
  idempotent: boolean;
  snapshot?: Roster;
  errorCount?: number;
  warningCount?: number;
}> {
  const payload = {
    roster_id: p.rosterId,
    expected_version: p.expectedVersion,
    action_mode: p.actionMode,
    request_id: p.requestId,
    change_id: p.changeId ?? null,
    change_type: p.changeType ?? null,
    change_payload: p.changePayload ?? null,
    reason: p.reason,
    snapshot: p.snapshot,
    error_count: p.errorCount,
    warning_count: p.warningCount,
    actor: p.actor,
    audit_action: p.auditAction,
    before_summary: p.beforeSummary,
    after_summary: p.afterSummary,
    leave_upsert: p.leaveUpsert ?? null,
    leave_delete: p.leaveDelete ?? null,
    credits_earned: p.creditsEarned ?? [],
    credits_used: p.creditsUsed ?? [],
    credits_cleared: p.creditsCleared ?? [],
  };

  const { data: res, error } = await client.rpc('rpc_apply_change', { payload });
  if (error) throw new Error(error.message);
  return {
    rosterId: res.roster_id as string,
    version: Number(res.version),
    changeId: (res.change_id as string | null) ?? null,
    idempotent: Boolean(res.idempotent),
    snapshot: res.snapshot as Roster | undefined,
    errorCount: res.error_count !== undefined ? Number(res.error_count) : undefined,
    warningCount: res.warning_count !== undefined ? Number(res.warning_count) : undefined,
  };
}
