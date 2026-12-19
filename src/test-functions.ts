import assert from 'node:assert/strict';
import 'dotenv/config';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { handleApplyChange, handleGenerate, handleValidate, handleWhatIf } from './api-handlers';
import { loadCarryInHistoryFromDb, loadDataset, loadRoster } from './db';
import { generateBestRoster, replayRoster } from './engine';

async function tableCounts(client: SupabaseClient) {
  const tables = ['rosters', 'roster_entries', 'roster_covers', 'roster_changes', 'roster_versions', 'roster_audit_log', 'leaves', 'comp_off_credits'];
  const out: Record<string, number> = {};
  for (const t of tables) {
    const { count, error } = await client.from(t).select('*', { count: 'exact', head: true });
    if (error) throw new Error(`count(${t}) failed: ${error.message}`);
    out[t] = count ?? 0;
  }
  return out;
}

async function main() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !serviceKey || !anonKey) {
    console.error('Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or SUPABASE_ANON_KEY in .env');
    process.exit(1);
  }

  const service = createClient(url, serviceKey, { auth: { persistSession: false } });
  const anon = createClient(url, anonKey, { auth: { persistSession: false } });

  // 1) Generate 2027-01 twice with same seed and compare to local engine
  const g1 = await handleGenerate(service, { month: '2027-01', seed: 42, restarts: 30 }, 'gen-1');
  assert.equal(g1.status, 200, `Expected 200 on generate, got ${g1.status}: ${JSON.stringify(g1.body)}`);
  assert.ok(g1.body.ok);
  const rosterId1 = g1.body.data.rosterId;

  const loaded1 = await loadRoster(service, rosterId1);
  assert.ok(loaded1);
  const dbData = await loadDataset(service);
  const { history } = await loadCarryInHistoryFromDb(service, dbData, '2027-01');
  const localBest = generateBestRoster(dbData, '2027-01', { seed: 42, restarts: 30, history });
  const sortCovers = (cs: typeof localBest.roster.covers) =>
    [...cs].sort((a, b) => a.date.localeCompare(b.date) || a.processId.localeCompare(b.processId) || a.employeeId.localeCompare(b.employeeId));
  assert.equal(JSON.stringify(loaded1.managed.base.entries), JSON.stringify(localBest.roster.entries), 'DB generated entries must match local engine');
  assert.equal(JSON.stringify(sortCovers(loaded1.managed.base.covers)), JSON.stringify(sortCovers(localBest.roster.covers)), 'DB generated covers must match local engine');

  // Second generate on same seed archives first draft cleanly and produces identical roster
  const g2 = await handleGenerate(service, { month: '2027-01', seed: 42, restarts: 30 }, 'gen-2');
  assert.ok(g2.body.ok);
  const rosterId = g2.body.data.rosterId;
  const loaded2 = await loadRoster(service, rosterId);
  assert.equal(JSON.stringify(loaded2!.managed.base.entries), JSON.stringify(loaded1.managed.base.entries));

  // Published month (2026-12) must refuse generate with 409 PUBLISHED_LOCKED
  const gPub = await handleGenerate(service, { month: '2026-12', seed: 42 }, 'gen-pub');
  assert.equal(gPub.status, 409);
  assert.ok(!gPub.body.ok && gPub.body.error.code === 'PUBLISHED_LOCKED');

  // 2) Validate by reference & dry-run (using anon read-only client)
  const vRef = await handleValidate(anon, { rosterId, includeSuggestions: false }, 'val-1');
  assert.ok(vRef.body.ok);
  assert.equal(vRef.body.data.counts.errors, g2.body.data.counts.errors);
  assert.ok(vRef.body.durationMs < 2000, `Expected fast validate, got ${vRef.body.durationMs}ms`);

  const countsBeforeDryRun = await tableCounts(service);
  const vDry = await handleValidate(
    anon,
    {
      rosterId,
      compareToCurrent: true,
      proposedEdits: [{ id: 'dry-1', type: 'MANUAL_EDIT', employeeId: 'e06', date: '2027-01-05', status: 'WEEKLY_OFF' }],
    },
    'val-dry',
  );
  assert.ok(vDry.body.ok);
  assert.ok((vDry.body.data.diff?.newIssues.length ?? 0) > 0, 'Dry run must flag bad manual edit');
  assert.deepEqual(await tableCounts(service), countsBeforeDryRun, 'Dry-run validate must not alter DB');

  // 3) apply-change: Change A (sole 365-day owner), Suggestion fix, Change B, Add+Remove round-trip, stale version, idempotency
  const chA = await handleApplyChange(service, {
    rosterId,
    baseVersion: 1,
    requestId: 'req-change-a',
    reason: 'Sole owner sick leave',
    action: { kind: 'ADD_LEAVE', employeeId: 'e06', date: '2027-01-12', leaveType: 'PLANNED' },
  });
  assert.equal(chA.status, 200);
  assert.ok(chA.body.ok);
  assert.equal(chA.body.data.version, 2);
  const gapA = chA.body.data.newIssues.find(i => i.code === 'COVERAGE_GAP');
  assert.ok(gapA && (gapA.suggestions?.length ?? 0) > 0, 'Change A must flag COVERAGE_GAP with suggestions');
  assert.ok(chA.body.data.ripple.length > 0, 'Change A must return ripple');

  // Stale baseVersion=1 must fail with 409 VERSION_CONFLICT
  const stale = await handleApplyChange(service, {
    rosterId,
    baseVersion: 1,
    requestId: 'req-stale',
    reason: 'Stale write',
    action: { kind: 'ADD_LEAVE', employeeId: 'e08', date: '2027-01-13', leaveType: 'PLANNED' },
  });
  assert.equal(stale.status, 409);
  assert.ok(!stale.body.ok && stale.body.error.code === 'VERSION_CONFLICT');

  // Duplicate requestId must be idempotent
  const dup = await handleApplyChange(service, {
    rosterId,
    baseVersion: 1,
    requestId: 'req-change-a',
    reason: 'Retry',
    action: { kind: 'ADD_LEAVE', employeeId: 'e06', date: '2027-01-12', leaveType: 'PLANNED' },
  });
  assert.equal(dup.status, 200, `dup status: ${JSON.stringify(dup.body)}`);
  assert.ok(dup.body.ok, `dup not ok: ${JSON.stringify(dup.body)}`);
  assert.ok(dup.body.data.idempotent, `dup not idempotent: ${JSON.stringify(dup.body)}`);
  assert.equal(dup.body.data.version, 2, `dup version mismatch: ${JSON.stringify(dup.body)}`);

  // Apply suggestion #1 for Change A
  const sgId = gapA!.suggestions![0].id;
  const fixA = await handleApplyChange(service, {
    rosterId,
    baseVersion: 2,
    requestId: 'req-fix-a',
    reason: 'Apply top cover suggestion',
    action: { kind: 'APPLY_SUGGESTION', suggestionId: sgId },
  });
  assert.ok(fixA.body.ok && fixA.body.data.version === 3, `fixA failed: ${JSON.stringify(fixA.body)}`);
  assert.ok(fixA.body.data.resolvedIssues.some(i => i.id === gapA!.id), 'Applying suggestion must resolve gapA');

  // Add then remove leave on clean employee -> identical to v3
  const beforeTmp = replayRoster(dbData, (await loadRoster(service, rosterId))!.managed);
  const addTmp = await handleApplyChange(service, {
    rosterId,
    baseVersion: 3,
    requestId: 'req-tmp-leave',
    reason: 'Temporary leave',
    action: { kind: 'ADD_LEAVE', employeeId: 'e08', date: '2027-01-15', leaveType: 'PLANNED' },
  });
  assert.ok(addTmp.body.ok && addTmp.body.data.version === 4, `addTmp failed: ${JSON.stringify(addTmp.body)}`);
  const remTmp = await handleApplyChange(service, {
    rosterId,
    baseVersion: 4,
    requestId: 'req-rem-tmp',
    reason: 'Cancelled leave',
    action: { kind: 'REMOVE_LEAVE', changeId: addTmp.body.data.changeId! },
  });
  assert.ok(remTmp.body.ok && remTmp.body.data.version === 5, `remTmp failed: ${JSON.stringify(remTmp.body)}`);
  const afterRem = replayRoster(dbData, (await loadRoster(service, rosterId))!.managed);
  assert.equal(JSON.stringify(afterRem.roster.entries), JSON.stringify(beforeTmp.roster.entries), 'Add+remove leave must restore identical entries');
  assert.equal(JSON.stringify(afterRem.roster.covers), JSON.stringify(beforeTmp.roster.covers), 'Add+remove leave must restore identical covers');

  // 4) What-If Sunday-operation scenario (read-only client, zero table row changes)
  const countsBeforeWhatIf = await tableCounts(service);
  const wi = await handleWhatIf(
    anon,
    {
      rosterId,
      brandUpdates: [{ processId: 'm4-ndr', calendar: 'ALL_365' }],
    },
    'wi-sun',
  );
  assert.ok(wi.body.ok);
  assert.ok(wi.body.data.newIssues.some(i => i.code === 'COVERAGE_GAP' && i.processId === 'm4-ndr'), 'Sunday scenario must flag m4-ndr gaps');
  assert.deepEqual(await tableCounts(service), countsBeforeWhatIf, 'What-If must leave every table unchanged');

  // 5) Bad inputs return 400 BAD_INPUT
  const badGen = await handleGenerate(service, { month: '2027/01' }, 'bad-gen');
  assert.equal(badGen.status, 400);
  const badEmp = await handleApplyChange(service, {
    rosterId,
    baseVersion: 5,
    requestId: 'req-bad-emp',
    reason: 'Test',
    action: { kind: 'ADD_LEAVE', employeeId: 'unknown99', date: '2027-01-12', leaveType: 'PLANNED' },
  });
  assert.equal(badEmp.status, 400);

  console.log('=== PHASE 3 BACKEND CONTRACT TESTS: PASS ===');
  console.log(`  Generated & verified roster ${rosterId} (v1 -> v5), validated < ${vRef.body.durationMs}ms, 409 conflict, idempotency, round-trip, and read-only What-If.`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
