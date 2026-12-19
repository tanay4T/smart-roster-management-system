import { dataset as data } from './seed';
import {
  addLeave,
  addRosterChange,
  applySuggestion,
  computeFairnessStats,
  coverageGrid,
  createManagedRoster,
  Ctx,
  extractCarryInHistory,
  generateBestRoster,
  reconcileCompOffCredits,
  removeRosterChange,
  validate,
  type CompOffCredit,
  type Issue,
} from './engine';

const month = '2027-01';
const tally = (is: Issue[]) => is.reduce((a, i) => ((a[i.code] = (a[i.code] || 0) + 1), a), {} as Record<string, number>);
const show = (is: Issue[], n = 6) => is.slice(0, n).forEach(i => console.log(`  [${i.severity}] ${i.message}`));

console.log(`Dataset: ${data.employees.length} employees, ${data.pods.length} pods, ${data.brands.length} brands, ${data.processes.length} processes`);
const dec = generateBestRoster(data, '2026-12', { seed: 42, restarts: 15 });
const history = extractCarryInHistory(dec.roster, 6);
const creditLedger: CompOffCredit[] = [
  { id: 'dec-e24', employeeId: 'e24', earnedDate: '2026-12-25', expiryDate: '2027-01-24', reason: 'Christmas' },
];
const best = generateBestRoster(data, month, { seed: 42, restarts: 30, history, creditLedger });
const r0 = best.roster;
const base = validate(data, r0, { history, creditLedger });
console.log('\n=== 1. GENERATED ROSTER', month, '(with Dec carry-in + credit ledger + 30 restarts) ===');
console.log('Baseline score:', best.baselineScore);
console.log('Best score:    ', best.bestScore, `(restart #${best.restartUsed}/${best.runsCompleted})`);
console.log('Issue counts:', tally(base));
console.log('Auto-cover notes:', r0.notes.length); r0.notes.slice(0, 4).forEach(n => console.log('  -', n));
const gaps = coverageGrid(data, r0).flatMap(g => g.days.filter(d => !d.ok));
console.log('Coverage gaps after generation:', gaps.length);
console.log('Errors:'); show(base.filter(i => i.severity === 'ERROR'), 8);
console.log('Structural warnings:'); show(base.filter(i => i.code === 'STRUCTURAL'), 5);

const rec = reconcileCompOffCredits(data, r0, creditLedger);
console.log(`\nComp-off credits earned in ${month}: ${rec.earnedThisMonth.length} | used: ${rec.usedCredits.length} | expiring soon: ${rec.expiringCredits.length}`);
const fairness = computeFairnessStats(data, r0, { history });
console.log('Fairness by schedule group:');
fairness.byGroup.forEach(g => console.log(`  ${g.group} (n=${g.employeeCount}): work avg=${g.workingDays.avg} [${g.workingDays.min}..${g.workingDays.max}, spread=${g.workingDays.spread}], weekendRest avg=${g.weekendRestDays.avg}, covers=${g.totalCoversGiven}`));

// ---- Change A: sole owner of a 365-day brand takes leave ----
const c = new Ctx(data);
const owner = c.staffOf.get('b01-cs')![0];
console.log(`\n=== 2. CHANGE A: ${c.name(owner)} (sole owner of Zenith Apparel, 365 days) takes leave on 2027-01-12 ===`);
const a = addLeave(data, r0, { employeeId: owner, date: '2027-01-12', type: 'PLANNED' });
console.log('Dropped backup bookings:', a.droppedCovers.length);
console.log('NEW issues:'); show(a.newIssues.filter(i => i.severity === 'ERROR'));
const gap = a.newIssues.find(i => i.code === 'COVERAGE_GAP');
if (gap) {
  console.log('Suggested fixes:'); gap.suggestions!.forEach((s, i) => console.log(`  ${i + 1}. [${s.type}] ${s.label}`));
  const fixed = applySuggestion(a.roster, gap.suggestions![0]);
  const after = validate(a.data, fixed);
  console.log('After applying fix #1, gap still present?', after.some(i => i.id === gap.id));
}

// ---- Change B: one of three employees of a multi-employee brand is out ----
const m1cs = c.staffOf.get('m1-cs')![0];
console.log(`\n=== 3. CHANGE B: ${c.name(m1cs)} (Aurora Cosmetics CS, 3-person brand) out on Sunday 2027-01-10 ===`);
const b = addLeave(data, r0, { employeeId: m1cs, date: '2027-01-10', type: 'PLANNED' });
show(b.newIssues.filter(i => i.severity === 'ERROR'));
const gapB = b.newIssues.find(i => i.code === 'COVERAGE_GAP');
if (gapB) gapB.suggestions!.forEach((s, i) => console.log(`  ${i + 1}. [${s.type}] ${s.label}`));
else console.log('  Remaining team can absorb it: no gap.');

// ---- Manual edit validation: force an invalid edit ----
console.log('\n=== 4. MANUAL EDIT: manager marks the only Zenith CS owner OFF on a working day ===');
const r4 = structuredClone(r0); r4.entries[owner]['2027-01-05'] = 'WEEKLY_OFF'; r4.entries[owner]['2027-01-06'] = 'WEEKLY_OFF';
show(validate(data, r4, { history, creditLedger }).filter(i => i.date === '2027-01-05' || i.date === '2027-01-06').filter(i => i.severity === 'ERROR'), 3);

// ---- Base-plus-log leave add & remove round-trip ----
console.log('\n=== 5. BASE-PLUS-LOG ROUND-TRIP ===');
const managed0 = createManagedRoster(r0);
const added = addRosterChange(data, managed0, { id: 'demo-lv', type: 'LEAVE', leave: { employeeId: owner, date: '2027-01-12', type: 'PLANNED' }, reason: 'Sudden sick leave' }, { history, creditLedger });
const removed = removeRosterChange(data, added.managed, 'demo-lv', { history, creditLedger });
console.log('Added leave new errors:', added.newIssues.filter(i => i.severity === 'ERROR').length, '| exact match after removal:', JSON.stringify(removed.roster) === JSON.stringify(managed0.base));
