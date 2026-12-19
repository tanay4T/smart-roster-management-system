import { loadCarryInHistoryFromDb, loadCompOffCredits, loadDataset, saveRosterViaRpc } from '../_shared/db.ts';
import { generateBestRoster, validate } from '../_shared/engine.ts';
import { corsHeaders, createServiceClient } from '../_shared/http.ts';
import { dataset as baseSeed } from '../_shared/seed.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  try {
    const client = createServiceClient();

    // Clear in FK-safe order
    await client.from('comp_off_credits').delete().neq('id', '');
    await client.from('rosters').delete().neq('id', '00000000-0000-0000-0000-000000000000');
    await client.from('assignments').delete().neq('employee_id', '');
    await client.from('leaves').delete().neq('employee_id', '');
    await client.from('holidays').delete().neq('name', '');
    await client.from('processes').delete().neq('id', '');
    await client.from('brands').delete().neq('id', '');
    await client.from('settings').delete().neq('key', '');
    await client.from('pods').update({ lead_id: null }).neq('id', '');
    await client.from('employees').delete().neq('id', '');
    await client.from('pods').delete().neq('id', '');

    await client.from('shifts').upsert([{ id: 'default', name: 'Standard Day Shift', start_time: '09:00', end_time: '18:00' }]);
    await client.from('pods').insert(baseSeed.pods.map(p => ({ id: p.id, name: p.name, lead_id: null, active: true })));
    await client.from('employees').insert(
      baseSeed.employees.map(e => ({
        id: e.id, name: e.name, pod_id: e.podId, is_lead: e.isLead,
        preferred_off: e.preferredOff ?? null, fixed_weekly_off: null, active: true,
      })),
    );
    for (const p of baseSeed.pods) {
      await client.from('pods').update({ lead_id: p.leadId }).eq('id', p.id);
    }
    await client.from('brands').insert(baseSeed.brands.map(b => ({ id: b.id, name: b.name, active: true })));
    await client.from('processes').insert(
      baseSeed.processes.map(p => ({
        id: p.id, brand_id: p.brandId, name: p.name, calendar: p.calendar,
        min_staff: p.minStaff, min_staff_by_weekday: p.minStaffByWeekday ?? {}, shift_id: 'default', active: true,
      })),
    );
    await client.from('assignments').insert(baseSeed.assignments.map(a => ({ employee_id: a.employeeId, process_id: a.processId })));
    await client.from('holidays').insert([
      { date: '2026-12-25', name: 'Christmas Day' },
      ...baseSeed.holidays.map(h => ({ date: h.date, name: h.name })),
    ]);
    await client.from('leaves').insert([
      { employee_id: 'e26', date: '2026-12-15', type: 'PLANNED' },
      ...baseSeed.leaves.map(l => ({ employee_id: l.employeeId, date: l.date, type: l.type })),
    ]);
    await client.from('settings').insert(Object.entries(baseSeed.settings).map(([key, value]) => ({ key, value })));

    const ds = await loadDataset(client);
    const dec = generateBestRoster(ds, '2026-12', { seed: 42, restarts: 15 });
    const decErrors = validate(ds, dec.roster).filter(i => i.severity === 'ERROR').length;
    const decSaved = await saveRosterViaRpc(client, {
      data: ds, base: dec.roster, status: decErrors === 0 ? 'PUBLISHED' : 'DRAFT',
      seed: 42, reason: 'Demo reset: Dec 2026 baseline', actor: 'reset-demo',
    });
    const { history } = await loadCarryInHistoryFromDb(client, ds, '2027-01');
    const credits = await loadCompOffCredits(client);
    const jan = generateBestRoster(ds, '2027-01', { seed: 42, restarts: 30, history, creditLedger: credits });
    const janSaved = await saveRosterViaRpc(client, {
      data: ds, base: jan.roster, status: 'DRAFT', seed: 42, prevRosterId: decSaved.rosterId,
      reason: 'Demo reset: Jan 2027 draft', actor: 'reset-demo', history, creditLedger: credits,
    });

    return json({ ok: true, requestId, data: { decRosterId: decSaved.rosterId, janRosterId: janSaved.rosterId } });
  } catch (err) {
    return json({ ok: false, requestId, error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) } }, 500);
  }
});
