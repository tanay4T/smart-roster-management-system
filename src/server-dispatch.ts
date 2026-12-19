import { createClient } from '@supabase/supabase-js';
import { handleApplyChange, handleGenerate, handleValidate, handleWhatIf } from './api-handlers';
import type { ApplyChangeRequest, GenerateRequest, ValidateRequest, WhatIfRequest } from './contracts';
import { loadCarryInHistoryFromDb, loadCompOffCredits, loadDataset, loadRoster, saveRosterViaRpc } from './db';
import { Ctx, generateBestRoster, replayRoster, validate } from './engine';
import { dataset as baseSeed } from './seed';

export interface DispatchResult {
  status: number;
  body: unknown;
}

function getEnv(key: string): string | undefined {
  return process.env[key];
}

function getClients() {
  const url = getEnv('SUPABASE_URL') || getEnv('VITE_SUPABASE_URL');
  const anonKey = getEnv('SUPABASE_ANON_KEY') || getEnv('VITE_SUPABASE_ANON_KEY');
  const serviceKey = getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_ANON_KEY in server environment.');
  }
  const anon = createClient(url, anonKey, { auth: { persistSession: false } });
  const service = serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null;
  return { anon, service };
}

async function handleResetDemo(requestId: string): Promise<DispatchResult> {
  const { service } = getClients();
  if (!service) {
    return {
      status: 500,
      body: { ok: false, requestId, error: { code: 'INTERNAL', message: 'SUPABASE_SERVICE_ROLE_KEY is required on the server for reset-demo.' } },
    };
  }

  await service.from('comp_off_credits').delete().neq('id', '');
  await service.from('rosters').delete().neq('id', '00000000-0000-0000-0000-000000000000');
  await service.from('assignments').delete().neq('employee_id', '');
  await service.from('leaves').delete().neq('employee_id', '');
  await service.from('holidays').delete().neq('name', '');
  await service.from('processes').delete().neq('id', '');
  await service.from('brands').delete().neq('id', '');
  await service.from('settings').delete().neq('key', '');
  await service.from('pods').update({ lead_id: null }).neq('id', '');
  await service.from('employees').delete().neq('id', '');
  await service.from('pods').delete().neq('id', '');

  await service.from('shifts').upsert([{ id: 'default', name: 'Standard Day Shift', start_time: '09:00', end_time: '18:00' }]);
  await service.from('pods').insert(baseSeed.pods.map(p => ({ id: p.id, name: p.name, lead_id: null, active: true })));
  await service.from('employees').insert(
    baseSeed.employees.map(e => ({
      id: e.id, name: e.name, pod_id: e.podId, is_lead: e.isLead,
      preferred_off: e.preferredOff ?? null, fixed_weekly_off: null, active: true,
    })),
  );
  for (const p of baseSeed.pods) {
    await service.from('pods').update({ lead_id: p.leadId }).eq('id', p.id);
  }
  await service.from('brands').insert(baseSeed.brands.map(b => ({ id: b.id, name: b.name, active: true })));
  await service.from('processes').insert(
    baseSeed.processes.map(p => ({
      id: p.id, brand_id: p.brandId, name: p.name, calendar: p.calendar,
      min_staff: p.minStaff, min_staff_by_weekday: p.minStaffByWeekday ?? {}, shift_id: 'default', active: true,
    })),
  );
  await service.from('assignments').insert(baseSeed.assignments.map(a => ({ employee_id: a.employeeId, process_id: a.processId })));
  await service.from('holidays').insert([
    { date: '2026-12-25', name: 'Christmas Day' },
    ...baseSeed.holidays.map(h => ({ date: h.date, name: h.name })),
  ]);
  await service.from('leaves').insert([
    { employee_id: 'e26', date: '2026-12-15', type: 'PLANNED' },
    ...baseSeed.leaves.map(l => ({ employee_id: l.employeeId, date: l.date, type: l.type })),
  ]);
  await service.from('settings').insert(Object.entries(baseSeed.settings).map(([key, value]) => ({ key, value })));

  const ds = await loadDataset(service);
  const dec = generateBestRoster(ds, '2026-12', { seed: 42, restarts: 15 });
  const decErrors = validate(ds, dec.roster).filter(i => i.severity === 'ERROR').length;
  const decSaved = await saveRosterViaRpc(service, {
    data: ds, base: dec.roster, status: decErrors === 0 ? 'PUBLISHED' : 'DRAFT',
    seed: 42, reason: 'Demo reset: Dec 2026 baseline', actor: 'reset-demo',
  });
  const { history } = await loadCarryInHistoryFromDb(service, ds, '2027-01');
  const credits = await loadCompOffCredits(service);
  const jan = generateBestRoster(ds, '2027-01', { seed: 42, restarts: 30, history, creditLedger: credits });
  const janSaved = await saveRosterViaRpc(service, {
    data: ds, base: jan.roster, status: 'DRAFT', seed: 42, prevRosterId: decSaved.rosterId,
    reason: 'Demo reset: Jan 2027 draft', actor: 'reset-demo', history, creditLedger: credits,
  });

  return { status: 200, body: { ok: true, requestId, data: { decRosterId: decSaved.rosterId, janRosterId: janSaved.rosterId } } };
}

async function handleExplain(body: { rosterId?: string; version?: number; issueId?: string }, requestId: string): Promise<DispatchResult> {
  if (!body?.rosterId || !body?.issueId) {
    return { status: 400, body: { ok: false, requestId, error: { code: 'BAD_INPUT', message: 'rosterId and issueId are required.' } } };
  }
  const { anon } = getClients();
  const [ds, loaded, ledger] = await Promise.all([
    loadDataset(anon),
    loadRoster(anon, body.rosterId, body.version),
    loadCompOffCredits(anon),
  ]);
  if (!loaded) {
    return { status: 404, body: { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Roster not found.' } } };
  }
  const { history } = await loadCarryInHistoryFromDb(anon, ds, loaded.record.month);
  const replayed = replayRoster(ds, loaded.managed, { history, creditLedger: ledger, includeSuggestions: true });
  const roster = body.version !== undefined && loaded.versionSnapshot ? loaded.versionSnapshot : replayed.roster;
  const issues = validate(ds, roster, { history, creditLedger: ledger, includeSuggestions: true });
  const issue = issues.find(i => i.id === body.issueId);
  if (!issue) {
    return { status: 404, body: { ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Issue not found.' } } };
  }

  const fallback = {
    explanation: issue.message + (issue.suggestions?.[0] ? ` Suggested first step: ${issue.suggestions[0].label}.` : ''),
    aiGenerated: false,
    cachedAt: new Date().toISOString(),
  };

  const apiKey = getEnv('ANTHROPIC_API_KEY');
  if (!apiKey) return { status: 200, body: { ok: true, requestId, data: fallback } };

  try {
    const c = new Ctx(ds);
    const assignedStaff = issue.processId
      ? (c.staffOf.get(issue.processId) ?? []).map(eid => ({
          name: c.name(eid),
          status: issue.date ? roster.entries[eid]?.[issue.date] ?? 'WORK' : 'UNKNOWN',
        }))
      : [];
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: getEnv('ANTHROPIC_MODEL') || 'claude-3-5-haiku-latest',
        max_tokens: 180,
        system: 'Explain the scheduling conflict in at most 3 plain-English sentences using ONLY the supplied facts.',
        messages: [{ role: 'user', content: JSON.stringify({ issue, assignedStaff }) }],
      }),
    });
    if (!resp.ok) return { status: 200, body: { ok: true, requestId, data: fallback } };
    const llm = (await resp.json()) as { content?: { type: string; text?: string }[] };
    const text = llm.content?.find(x => x.type === 'text')?.text?.trim();
    return {
      status: 200,
      body: { ok: true, requestId, data: text ? { explanation: text, aiGenerated: true, cachedAt: new Date().toISOString() } : fallback },
    };
  } catch {
    return { status: 200, body: { ok: true, requestId, data: fallback } };
  }
}

export async function dispatchApiRequest(fnName: string, body: unknown, requestId: string): Promise<DispatchResult> {
  const { anon, service } = getClients();
  switch (fnName) {
    case 'generate':
      if (!service) return { status: 500, body: { ok: false, requestId, error: { code: 'INTERNAL', message: 'SUPABASE_SERVICE_ROLE_KEY missing on server.' } } };
      return handleGenerate(service, body as GenerateRequest, requestId);
    case 'validate':
      return handleValidate(anon, body as ValidateRequest, requestId);
    case 'apply-change':
      if (!service) return { status: 500, body: { ok: false, requestId, error: { code: 'INTERNAL', message: 'SUPABASE_SERVICE_ROLE_KEY missing on server.' } } };
      return handleApplyChange(service, body as ApplyChangeRequest, requestId);
    case 'whatif':
      return handleWhatIf(anon, body as WhatIfRequest, requestId);
    case 'reset-demo':
      return handleResetDemo(requestId);
    case 'explain':
      return handleExplain(body as { rosterId?: string; version?: number; issueId?: string }, requestId);
    default:
      return { status: 404, body: { ok: false, requestId, error: { code: 'NOT_FOUND', message: `Unknown API function: ${fnName}` } } };
  }
}
