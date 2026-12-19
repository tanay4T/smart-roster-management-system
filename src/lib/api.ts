import { loadDataset } from '../db';
import type { CalendarType, Dataset, Employee, Holiday, Process, Settings } from '../engine';
import { dataset as seedDefaults } from '../seed';
import { FUNCTIONS_URL, supabase } from './supabase';

export interface MonthRosterSummary {
  id: string;
  month: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  seed: number | null;
  staleSince: string | null;
  createdAt: string;
  latestVersion: number;
  errorCount: number;
  warningCount: number;
}

export interface DeleteImpact {
  usedInRosters: number;
  assignedCount: number;
  canHardDelete: boolean;
  summary: string;
}

export async function fetchDataset(): Promise<Dataset> {
  return loadDataset(supabase);
}

export async function fetchMonthRosters(month: string): Promise<MonthRosterSummary[]> {
  const { data: rosters, error } = await supabase
    .from('rosters')
    .select('id,month,status,seed,stale_since,created_at')
    .eq('month', month)
    .neq('status', 'ARCHIVED')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  if (!rosters?.length) return [];

  const ids = rosters.map(r => r.id as string);
  const { data: vers, error: vErr } = await supabase
    .from('roster_versions')
    .select('roster_id,version,error_count,warning_count')
    .in('roster_id', ids)
    .order('version', { ascending: false });
  if (vErr) throw new Error(vErr.message);

  const latestByRoster = new Map<string, { version: number; errorCount: number; warningCount: number }>();
  for (const v of vers ?? []) {
    const rid = v.roster_id as string;
    if (!latestByRoster.has(rid)) {
      latestByRoster.set(rid, {
        version: Number(v.version),
        errorCount: Number(v.error_count),
        warningCount: Number(v.warning_count),
      });
    }
  }

  return rosters.map(r => {
    const v = latestByRoster.get(r.id as string);
    return {
      id: r.id as string,
      month: r.month as string,
      status: r.status as MonthRosterSummary['status'],
      seed: r.seed === null ? null : Number(r.seed),
      staleSince: (r.stale_since as string | null) ?? null,
      createdAt: r.created_at as string,
      latestVersion: v?.version ?? 1,
      errorCount: v?.errorCount ?? 0,
      warningCount: v?.warningCount ?? 0,
    };
  });
}

// ---------- Impact checks (archive vs hard-delete) ----------
export async function getEmployeeImpact(employeeId: string, assignedCount: number): Promise<DeleteImpact> {
  const { data, error } = await supabase
    .from('roster_entries')
    .select('roster_id')
    .eq('employee_id', employeeId)
    .limit(50);
  if (error) throw new Error(error.message);
  const rosterIds = new Set((data ?? []).map(x => x.roster_id as string));
  const usedInRosters = rosterIds.size;
  const canHardDelete = usedInRosters === 0;
  return {
    usedInRosters,
    assignedCount,
    canHardDelete,
    summary: `Assigned to ${assignedCount} process(es) and appears in ${usedInRosters} saved roster(s). ${
      canHardDelete ? 'Unused in rosters — will be permanently deleted.' : 'Appears in saved rosters — will be archived so history stays intact.'
    }`,
  };
}

export async function getProcessImpact(processId: string, assignedCount: number): Promise<DeleteImpact> {
  const { data, error } = await supabase
    .from('roster_covers')
    .select('roster_id')
    .eq('process_id', processId)
    .limit(50);
  if (error) throw new Error(error.message);
  const usedInRosters = new Set((data ?? []).map(x => x.roster_id as string)).size;
  const canHardDelete = usedInRosters === 0;
  return {
    usedInRosters,
    assignedCount,
    canHardDelete,
    summary: `Has ${assignedCount} assigned employee(s) and ${usedInRosters} saved roster cover record(s). ${
      canHardDelete ? 'Will be permanently deleted.' : 'Will be archived to preserve roster history.'
    }`,
  };
}

export async function getBrandImpact(brandId: string, processIds: string[], assignedCount: number): Promise<DeleteImpact> {
  let usedInRosters = 0;
  if (processIds.length) {
    const { data, error } = await supabase
      .from('roster_covers')
      .select('roster_id')
      .in('process_id', processIds)
      .limit(50);
    if (error) throw new Error(error.message);
    usedInRosters = new Set((data ?? []).map(x => x.roster_id as string)).size;
  }
  const canHardDelete = usedInRosters === 0;
  return {
    usedInRosters,
    assignedCount,
    canHardDelete,
    summary: `Has ${processIds.length} process(es), ${assignedCount} assignment(s), and ${usedInRosters} saved roster reference(s). ${
      canHardDelete ? 'Will be permanently deleted.' : 'Will be archived along with its processes.'
    }`,
  };
}

// ---------- Employees ----------
export async function createEmployee(input: Omit<Employee, 'id'>): Promise<void> {
  const { error } = await supabase.from('employees').insert({
    name: input.name.trim(),
    pod_id: input.podId,
    is_lead: input.isLead,
    preferred_off: input.preferredOff ?? null,
    fixed_weekly_off: input.fixedWeeklyOff ?? null,
    active: true,
  });
  if (error) throw new Error(error.message);
}

export async function updateEmployee(id: string, input: Partial<Employee>): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.podId !== undefined) patch.pod_id = input.podId;
  if (input.isLead !== undefined) patch.is_lead = input.isLead;
  if ('preferredOff' in input) patch.preferred_off = input.preferredOff ?? null;
  if ('fixedWeeklyOff' in input) patch.fixed_weekly_off = input.fixedWeeklyOff ?? null;
  if (input.active !== undefined) patch.active = input.active;
  const { error } = await supabase.from('employees').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function removeOrArchiveEmployee(id: string, hardDelete: boolean): Promise<'deleted' | 'archived'> {
  if (hardDelete) {
    const { error } = await supabase.from('employees').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return 'deleted';
  }
  await updateEmployee(id, { active: false });
  return 'archived';
}

// ---------- Pods ----------
export async function createPod(name: string): Promise<void> {
  const { error } = await supabase.from('pods').insert({ name: name.trim(), lead_id: null, active: true });
  if (error) throw new Error(error.message);
}

export async function updatePod(id: string, patch: { name?: string; leadId?: string | null; active?: boolean }): Promise<void> {
  const body: Record<string, unknown> = {};
  if (patch.name !== undefined) body.name = patch.name.trim();
  if ('leadId' in patch) body.lead_id = patch.leadId || null;
  if (patch.active !== undefined) body.active = patch.active;
  const { error } = await supabase.from('pods').update(body).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function removeOrArchivePod(id: string, employeeCount: number): Promise<'deleted' | 'archived'> {
  if (employeeCount === 0) {
    const { error } = await supabase.from('pods').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return 'deleted';
  }
  await updatePod(id, { active: false });
  return 'archived';
}

// ---------- Brands & Processes ----------
export async function createBrand(name: string): Promise<string> {
  const { data, error } = await supabase.from('brands').insert({ name: name.trim(), active: true }).select('id').single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

export async function updateBrand(id: string, patch: { name?: string; active?: boolean }): Promise<void> {
  const body: Record<string, unknown> = {};
  if (patch.name !== undefined) body.name = patch.name.trim();
  if (patch.active !== undefined) body.active = patch.active;
  const { error } = await supabase.from('brands').update(body).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function removeOrArchiveBrand(id: string, hardDelete: boolean): Promise<'deleted' | 'archived'> {
  if (hardDelete) {
    const { error } = await supabase.from('brands').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return 'deleted';
  }
  await updateBrand(id, { active: false });
  await supabase.from('processes').update({ active: false }).eq('brand_id', id);
  return 'archived';
}

export async function createProcess(input: Omit<Process, 'id'>): Promise<void> {
  const { error } = await supabase.from('processes').insert({
    brand_id: input.brandId,
    name: input.name.trim(),
    calendar: input.calendar,
    min_staff: input.minStaff,
    min_staff_by_weekday: input.minStaffByWeekday ?? {},
    shift_id: 'default',
    active: true,
  });
  if (error) throw new Error(error.message);
}

export async function updateProcess(id: string, patch: Partial<Process>): Promise<void> {
  const body: Record<string, unknown> = {};
  if (patch.name !== undefined) body.name = patch.name.trim();
  if (patch.calendar !== undefined) body.calendar = patch.calendar;
  if (patch.minStaff !== undefined) body.min_staff = patch.minStaff;
  if ('minStaffByWeekday' in patch) body.min_staff_by_weekday = patch.minStaffByWeekday ?? {};
  if (patch.active !== undefined) body.active = patch.active;
  const { error } = await supabase.from('processes').update(body).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function bulkUpdateProcessCalendar(processIds: string[], calendar: CalendarType): Promise<void> {
  if (!processIds.length) return;
  const { error } = await supabase.from('processes').update({ calendar }).in('id', processIds);
  if (error) throw new Error(error.message);
}

export async function removeOrArchiveProcess(id: string, hardDelete: boolean): Promise<'deleted' | 'archived'> {
  if (hardDelete) {
    const { error } = await supabase.from('processes').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return 'deleted';
  }
  await updateProcess(id, { active: false });
  return 'archived';
}

// ---------- Assignments ----------
export async function addAssignment(employeeId: string, processId: string): Promise<void> {
  const { error } = await supabase.from('assignments').upsert({ employee_id: employeeId, process_id: processId });
  if (error) throw new Error(error.message);
}

export async function removeAssignment(employeeId: string, processId: string): Promise<void> {
  const { error } = await supabase.from('assignments').delete().eq('employee_id', employeeId).eq('process_id', processId);
  if (error) throw new Error(error.message);
}

export async function assignEmployeeToBrand(employeeId: string, processIds: string[]): Promise<void> {
  if (!processIds.length) return;
  const rows = processIds.map(process_id => ({ employee_id: employeeId, process_id }));
  const { error } = await supabase.from('assignments').upsert(rows);
  if (error) throw new Error(error.message);
}

// ---------- Holidays & Settings ----------
export async function upsertHoliday(h: Holiday): Promise<void> {
  const { error } = await supabase.from('holidays').upsert({ date: h.date, name: h.name.trim() });
  if (error) throw new Error(error.message);
}

export async function deleteHoliday(date: string): Promise<void> {
  const { error } = await supabase.from('holidays').delete().eq('date', date);
  if (error) throw new Error(error.message);
}

export async function updateSettingKey<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
  const { error } = await supabase.from('settings').upsert({ key, value });
  if (error) throw new Error(error.message);
}

export async function resetAllSettingsToDefault(): Promise<void> {
  const rows = Object.entries(seedDefaults.settings).map(([key, value]) => ({ key, value }));
  const { error } = await supabase.from('settings').upsert(rows);
  if (error) throw new Error(error.message);
}

export async function resetDemoMasterData(): Promise<{ mode: 'edge' | 'master-only' }> {
  // Prefer Edge Function if deployed so rosters also reset cleanly; fallback restores master tables via anon RLS
  try {
    const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    if (FUNCTIONS_URL && anon) {
      const resp = await fetch(`${FUNCTIONS_URL}/reset-demo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
      });
      if (resp.ok) return { mode: 'edge' };
    }
  } catch {
    // Fall back to direct master-table reset below
  }

  const ds = seedDefaults;
  await supabase.from('assignments').delete().neq('employee_id', '');
  await supabase.from('leaves').delete().neq('employee_id', '');
  await supabase.from('holidays').delete().neq('name', '');
  await supabase.from('settings').upsert(Object.entries(ds.settings).map(([key, value]) => ({ key, value })));
  await supabase.from('pods').upsert(ds.pods.map(p => ({ id: p.id, name: p.name, lead_id: null, active: true })));
  await supabase.from('employees').upsert(
    ds.employees.map(e => ({
      id: e.id, name: e.name, pod_id: e.podId, is_lead: e.isLead,
      preferred_off: e.preferredOff ?? null, fixed_weekly_off: null, active: true,
    })),
  );
  for (const p of ds.pods) {
    await supabase.from('pods').update({ lead_id: p.leadId }).eq('id', p.id);
  }
  await supabase.from('brands').upsert(ds.brands.map(b => ({ id: b.id, name: b.name, active: true })));
  await supabase.from('processes').upsert(
    ds.processes.map(p => ({
      id: p.id, brand_id: p.brandId, name: p.name, calendar: p.calendar,
      min_staff: p.minStaff, min_staff_by_weekday: p.minStaffByWeekday ?? {}, shift_id: 'default', active: true,
    })),
  );
  await supabase.from('assignments').upsert(ds.assignments.map(a => ({ employee_id: a.employeeId, process_id: a.processId })));
  await supabase.from('holidays').upsert([
    { date: '2026-12-25', name: 'Christmas Day' },
    ...ds.holidays.map(h => ({ date: h.date, name: h.name })),
  ]);
  await supabase.from('leaves').upsert([
    { employee_id: 'e26', date: '2026-12-15', type: 'PLANNED' },
    ...ds.leaves.map(l => ({ employee_id: l.employeeId, date: l.date, type: l.type })),
  ]);
  return { mode: 'master-only' };
}

export async function invokeEdgeFunction<T>(name: string, payload: unknown): Promise<{ ok: boolean; data?: T; error?: { code: string; message: string } }> {
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  const resp = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(anon ? { apikey: anon, Authorization: `Bearer ${anon}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  return (await resp.json()) as { ok: boolean; data?: T; error?: { code: string; message: string } };
}
