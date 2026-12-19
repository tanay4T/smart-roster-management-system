import assert from 'node:assert/strict';
import 'dotenv/config';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { loadCarryInHistoryFromDb, loadCompOffCredits, loadDataset, saveRoster } from './db';
import { extractCarryInHistory, generateBestRoster, validate, type Dataset, type Holiday, type Leave } from './engine';
import { dataset as baseSeed } from './seed';

const decHolidays: Holiday[] = [{ date: '2026-12-25', name: 'Christmas Day' }];
const decLeaves: Leave[] = [
  // e26 shares m2-cs with e27; Tuesday minStaff=1 so Dec 2026 still publishes cleanly with 0 errors
  { employeeId: 'e26', date: '2026-12-15', type: 'PLANNED' },
];

export const seedDatasetWithDec: Dataset = {
  ...baseSeed,
  holidays: [...decHolidays, ...baseSeed.holidays].sort((a, b) => a.date.localeCompare(b.date)),
  leaves: [...decLeaves, ...baseSeed.leaves].sort((a, b) => a.date.localeCompare(b.date) || a.employeeId.localeCompare(b.employeeId)),
};

function sortDatasetForParity(ds: Dataset): Dataset {
  return {
    ...ds,
    pods: [...ds.pods].sort((a, b) => a.id.localeCompare(b.id)),
    employees: [...ds.employees].sort((a, b) => a.id.localeCompare(b.id)),
    brands: [...ds.brands].sort((a, b) => a.id.localeCompare(b.id)),
    processes: [...ds.processes].sort((a, b) => a.id.localeCompare(b.id)),
    assignments: [...ds.assignments].sort((a, b) => a.employeeId.localeCompare(b.employeeId) || a.processId.localeCompare(b.processId)),
    holidays: [...ds.holidays].sort((a, b) => a.date.localeCompare(b.date)),
    leaves: [...ds.leaves].sort((a, b) => a.date.localeCompare(b.date) || a.employeeId.localeCompare(b.employeeId)),
  };
}

async function clearAll(client: SupabaseClient) {
  // Delete in FK-safe order (children before parents)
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
}

async function seedMasterData(client: SupabaseClient, ds: Dataset) {
  const must = <T,>(label: string, res: { error: { message: string } | null; data?: T }) => {
    if (res.error) throw new Error(`${label}: ${res.error.message}`);
  };

  must('shifts', await client.from('shifts').upsert([{ id: 'default', name: 'Standard Day Shift', start_time: '09:00', end_time: '18:00' }]));

  // 1) Pods first with lead_id = null to avoid circular FK failure
  must('pods(initial)', await client.from('pods').insert(ds.pods.map(p => ({ id: p.id, name: p.name, lead_id: null }))));

  // 2) Employees referencing pods
  must('employees', await client.from('employees').insert(ds.employees.map(e => ({
    id: e.id,
    name: e.name,
    pod_id: e.podId,
    is_lead: e.isLead,
    preferred_off: e.preferredOff ?? null,
  }))));

  // 3) Wire pod leads now that employees exist
  for (const p of ds.pods) {
    must(`pods.lead(${p.id})`, await client.from('pods').update({ lead_id: p.leadId }).eq('id', p.id));
  }

  must('brands', await client.from('brands').insert(ds.brands.map(b => ({ id: b.id, name: b.name }))));
  must('processes', await client.from('processes').insert(ds.processes.map(p => ({
    id: p.id,
    brand_id: p.brandId,
    name: p.name,
    calendar: p.calendar,
    min_staff: p.minStaff,
    min_staff_by_weekday: p.minStaffByWeekday ?? {},
    shift_id: 'default',
  }))));
  must('assignments', await client.from('assignments').insert(ds.assignments.map(a => ({
    employee_id: a.employeeId,
    process_id: a.processId,
  }))));
  must('holidays', await client.from('holidays').insert(ds.holidays.map(h => ({ date: h.date, name: h.name }))));
  must('leaves', await client.from('leaves').insert(ds.leaves.map(l => ({
    employee_id: l.employeeId,
    date: l.date,
    type: l.type,
  }))));

  const settingsRows = Object.entries(ds.settings).map(([key, value]) => ({ key, value }));
  must('settings', await client.from('settings').insert(settingsRows));
}

async function verifySeedAndParity(serviceClient: SupabaseClient, anonClient: SupabaseClient | null) {
  const dbData = await loadDataset(serviceClient);

  // 1) Exact row counts
  assert.equal(dbData.employees.length, 33, 'Expected 33 employees');
  assert.equal(dbData.pods.length, 5, 'Expected 5 pods');
  assert.equal(dbData.brands.length, 25, 'Expected 25 brands');
  assert.equal(dbData.processes.length, 41, 'Expected 41 processes');
  assert.equal(dbData.assignments.length, seedDatasetWithDec.assignments.length, 'Expected matching assignment count');

  // 2) Brand staffing distribution: 20 single-employee brands, 5 multi-employee brands (2-3 employees)
  let singleBrands = 0, multiBrands = 0;
  for (const b of dbData.brands) {
    const procIds = new Set(dbData.processes.filter(p => p.brandId === b.id).map(p => p.id));
    const emps = new Set(dbData.assignments.filter(a => procIds.has(a.processId)).map(a => a.employeeId));
    if (emps.size === 1) singleBrands++;
    else if (emps.size >= 2 && emps.size <= 3) multiBrands++;
    else throw new Error(`Brand ${b.name} has unexpected employee count ${emps.size}`);
  }
  assert.equal(singleBrands, 20, 'Expected 20 single-employee brands');
  assert.equal(multiBrands, 5, 'Expected 5 multi-employee brands');

  // 3) No orphan rows
  const empIds = new Set(dbData.employees.map(e => e.id));
  const procIds = new Set(dbData.processes.map(p => p.id));
  assert.ok(dbData.pods.every(p => empIds.has(p.leadId)), 'Every pod must have a valid lead');
  assert.ok(dbData.assignments.every(a => empIds.has(a.employeeId) && procIds.has(a.processId)), 'No orphan assignments');

  // 4) Parity test: DB dataset + carry-in vs in-memory dataset + carry-in
  const memSorted = sortDatasetForParity(seedDatasetWithDec);
  const dbSorted = sortDatasetForParity(dbData);
  const decMem = generateBestRoster(memSorted, '2026-12', { seed: 42, restarts: 15 });
  const decHistoryMem = extractCarryInHistory(decMem.roster, 6);
  const decHistoryDb = await loadCarryInHistoryFromDb(serviceClient, dbSorted, '2027-01');
  assert.ok(decHistoryDb.history, 'Expected published 2026-12 roster in DB for carry-in');
  assert.equal(JSON.stringify(decHistoryDb.history), JSON.stringify(decHistoryMem), 'Carry-in history from DB must match memory');

  const creditsDb = await loadCompOffCredits(serviceClient);
  const janMem = generateBestRoster(memSorted, '2027-01', { seed: 42, restarts: 30, history: decHistoryMem });
  const janDb = generateBestRoster(dbSorted, '2027-01', { seed: 42, restarts: 30, history: decHistoryDb.history });
  assert.equal(JSON.stringify(janDb.roster.entries), JSON.stringify(janMem.roster.entries), 'Parity check: entries must match');
  assert.equal(JSON.stringify(janDb.roster.covers), JSON.stringify(janMem.roster.covers), 'Parity check: covers must match');

  // 5) RLS & published uniqueness check (when anon key is configured)
  if (anonClient) {
    const readRes = await anonClient.from('rosters').select('id,month,status').limit(1);
    assert.ok(!readRes.error, `Anon select on rosters should succeed: ${readRes.error?.message}`);
    const writeRes = await anonClient.from('roster_entries').insert({
      roster_id: readRes.data?.[0]?.id ?? '00000000-0000-0000-0000-000000000000',
      employee_id: 'e01',
      date: '2027-01-01',
      status: 'WORK',
    });
    assert.ok(writeRes.error, 'Anon direct insert into roster_entries must be rejected by RLS');
  }

  console.log('Seed + DB verification passed:');
  console.log(`  Employees: ${dbData.employees.length} | Pods: ${dbData.pods.length} | Brands: ${dbData.brands.length} (20 single, 5 multi) | Processes: ${dbData.processes.length}`);
  console.log(`  Assignments: ${dbData.assignments.length} | Comp-off credits in DB: ${creditsDb.length}`);
  console.log('  Parity check (DB vs memory 2027-01 roster): IDENTICAL');
  if (anonClient) console.log('  RLS check (anon read allowed, anon write rejected): PASS');
}

async function main() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

  if (!url || !serviceKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env. Copy .env.example to .env and fill in your Supabase keys.');
    process.exit(1);
  }

  const serviceClient = createClient(url, serviceKey, { auth: { persistSession: false } });
  const anonClient = anonKey ? createClient(url, anonKey, { auth: { persistSession: false } }) : null;

  await clearAll(serviceClient);
  await seedMasterData(serviceClient, seedDatasetWithDec);

  // Generate and store Dec 2026 PUBLISHED roster (for Jan 2027 carry-in history)
  const dbSorted = sortDatasetForParity(await loadDataset(serviceClient));
  const decBest = generateBestRoster(dbSorted, '2026-12', { seed: 42, restarts: 15 });
  const decErrors = validate(dbSorted, decBest.roster).filter(i => i.severity === 'ERROR');
  const decStatus = decErrors.length === 0 ? 'PUBLISHED' : 'DRAFT';
  const decSaved = await saveRoster(serviceClient, {
    data: dbSorted,
    base: decBest.roster,
    status: decStatus,
    seed: 42,
    reason: 'Initial December 2026 baseline seed',
    actor: 'seed-script',
  });
  console.log(`Saved 2026-12 roster (${decSaved.rosterId}) as ${decStatus} (errors=${decErrors.length}).`);

  // Also seed initial Jan 2027 DRAFT roster using Dec carry-in + Dec comp-off credits
  const decHist = await loadCarryInHistoryFromDb(serviceClient, dbSorted, '2027-01');
  const credits = await loadCompOffCredits(serviceClient);
  const janBest = generateBestRoster(dbSorted, '2027-01', { seed: 42, restarts: 30, history: decHist.history, creditLedger: credits });
  const janSaved = await saveRoster(serviceClient, {
    data: dbSorted,
    base: janBest.roster,
    status: 'DRAFT',
    seed: 42,
    prevRosterId: decSaved.rosterId,
    reason: 'Initial January 2027 draft seed',
    actor: 'seed-script',
    history: decHist.history,
    creditLedger: credits,
  });
  console.log(`Saved 2027-01 roster (${janSaved.rosterId}) as DRAFT.`);

  await verifySeedAndParity(serviceClient, anonClient);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
