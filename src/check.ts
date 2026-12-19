import assert from 'node:assert/strict';
import { dataset as seedData } from './seed';
import {
  addRosterChange,
  compareRosterScores,
  computeFairnessStats,
  createManagedRoster,
  Ctx,
  extractCarryInHistory,
  generateBestRoster,
  generateRoster,
  generateRosterFromSeed,
  monthDates,
  mulberry32,
  reconcileCompOffCredits,
  removeRosterChange,
  replayRoster,
  validate,
  weekStart,
  type CalendarType,
  type CompOffCredit,
  type Dataset,
  type Employee,
  type Leave,
  type Process,
  type Roster,
} from './engine';

function assertCoverCapOrRelaxed(data: Dataset, r: Roster, label: string) {
  const counts = new Map<string, { employeeId: string; week: string; count: number }>();
  for (const cv of r.covers) {
    const wk = weekStart(cv.date);
    const key = `${cv.employeeId}\0${wk}`;
    const prev = counts.get(key);
    counts.set(key, { employeeId: cv.employeeId, week: wk, count: (prev?.count ?? 0) + 1 });
  }
  for (const { employeeId, week, count } of counts.values()) {
    if (count > data.settings.maxCoversPerWeek) {
      const hasNote = r.notes.some(n => n.includes(`Cover cap relaxed`) && n.includes(`(${employeeId})`) && n.includes(week));
      assert.ok(hasNote, `${label}: ${employeeId} has ${count} covers in week ${week} without relaxation note`);
    }
  }
}

function buildRandomDataset(seed: number, empCount: number): Dataset {
  const rng = mulberry32(seed);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rng() * arr.length)];
  const podCount = Math.max(3, Math.round(empCount / 7));
  const pods = Array.from({ length: podCount }, (_, i) => ({
    id: `pod${i + 1}`,
    name: `Pod ${i + 1}`,
    leadId: `e${String(i + 1).padStart(2, '0')}`,
  }));

  const employees: Employee[] = Array.from({ length: empCount }, (_, i) => {
    const isLead = i < podCount;
    return {
      id: `e${String(i + 1).padStart(2, '0')}`,
      name: `Emp ${i + 1}`,
      podId: `pod${isLead ? i + 1 : ((i - podCount) % podCount) + 1}`,
      isLead,
      preferredOff: isLead ? undefined : pick([0, 3, 6, undefined, undefined]),
    };
  });

  const operators = employees.filter(e => !e.isLead);
  const brandCount = Math.max(10, Math.round(operators.length * 0.9));
  const singleCount = Math.round(brandCount * 0.8);
  const brands = Array.from({ length: brandCount }, (_, i) => ({ id: `b${i + 1}`, name: `Brand ${i + 1}` }));
  const cals: CalendarType[] = ['ALL_365', 'DAILY_EXCEPT_PH', 'EXCEPT_SUN_PH'];
  const procNames = ['CS', 'ACC', 'NDR', 'RET'];
  const processes: Process[] = [];
  const assignments: { employeeId: string; processId: string }[] = [];

  for (let i = 0; i < brandCount; i++) {
    const bid = brands[i].id;
    const isSingle = i < singleCount;
    const numProcs = isSingle ? (rng() < 0.5 ? 1 : 2) : 2 + Math.floor(rng() * 2);
    const chosen = procNames.slice(0, numProcs);
    for (const pn of chosen) {
      const pid = `${bid}-${pn.toLowerCase()}`;
      const cal = pn === 'CS' ? pick(cals) : pick(['DAILY_EXCEPT_PH', 'EXCEPT_SUN_PH'] as CalendarType[]);
      processes.push({ id: pid, brandId: bid, name: pn, calendar: cal, minStaff: 1 });
    }
    const brandProcs = processes.filter(p => p.brandId === bid);
    if (isSingle) {
      const owner = operators[i % operators.length];
      for (const p of brandProcs) assignments.push({ employeeId: owner.id, processId: p.id });
    } else {
      const team = [operators[i % operators.length], operators[(i + 1) % operators.length], operators[(i + 2) % operators.length]];
      for (let k = 0; k < brandProcs.length; k++) {
        const p = brandProcs[k];
        if (k === 0 && rng() < 0.5) {
          p.minStaffByWeekday = { 1: 2 };
          assignments.push({ employeeId: team[0].id, processId: p.id });
          assignments.push({ employeeId: team[1].id, processId: p.id });
        } else {
          assignments.push({ employeeId: team[k % team.length].id, processId: p.id });
        }
      }
    }
  }

  const holidays = [
    { date: '2027-01-01', name: 'New Year' },
    { date: '2027-01-26', name: 'Republic Day' },
  ];
  const dates = monthDates('2027-01');
  const leaves: Leave[] = [];
  const usedLeaveKeys = new Set<string>();
  const leaveTarget = Math.max(4, Math.floor(operators.length * 0.25));
  for (let i = 0; i < leaveTarget; i++) {
    const emp = pick(operators);
    const d = pick(dates);
    const key = `${emp.id}:${d}`;
    if (usedLeaveKeys.has(key)) continue;
    usedLeaveKeys.add(key);
    leaves.push({ employeeId: emp.id, date: d, type: rng() < 0.85 ? 'PLANNED' : 'COMP_OFF' });
  }

  return {
    pods,
    employees,
    brands,
    processes,
    assignments,
    holidays,
    leaves,
    settings: { ...seedData.settings },
  };
}

// ---------- 1. Seed baseline + restarts + determinism ----------
const cSeed = new Ctx(seedData);
const bestSeed = generateBestRoster(seedData, '2027-01', { seed: 42, restarts: 30 });
const bestSeedRepeat = generateBestRoster(seedData, '2027-01', { seed: 42, restarts: 30 });
assert.equal(JSON.stringify(bestSeed.roster), JSON.stringify(bestSeedRepeat.roster), 'Same seed must produce identical roster');
assert.ok(compareRosterScores(bestSeed.bestScore, bestSeed.baselineScore) <= 0, 'Best roster must not be worse than baseline');

const seedIssues = validate(seedData, bestSeed.roster);
const seedGaps = seedIssues.filter(i => i.code === 'COVERAGE_GAP');
const seedUnexplained = seedGaps.filter(g => !cSeed.staffOf.get(g.processId!)!.some(e => ['LEAVE', 'COMP_OFF'].includes(bestSeed.roster.entries[e][g.date!])));
const seedHardBad = seedIssues.filter(i => ['NO_WEEKLY_OFF', 'MAX_CONSECUTIVE', 'WORK_ON_LEAVE', 'COVER_INVALID'].includes(i.code));
assert.equal(seedUnexplained.length, 0, 'Seed gaps must all be explained by leave/comp-off');
assert.equal(seedHardBad.length, 0, 'Seed roster must have zero generator hard-rule violations');
assertCoverCapOrRelaxed(seedData, bestSeed.roster, 'seed');

// ---------- 2. 1.1 Carry-in cross-month tests ----------
const decRoster = generateBestRoster(seedData, '2026-12', { seed: 42, restarts: 15 }).roster;
const decHistory = extractCarryInHistory(decRoster, 6);
const janWithHistory = generateBestRoster(seedData, '2027-01', { history: decHistory, seed: 42, restarts: 30 });
const janHistIssues = validate(seedData, janWithHistory.roster, { history: decHistory });
assert.equal(janHistIssues.filter(i => i.code === 'MAX_CONSECUTIVE').length, 0, 'Dec->Jan carry-in must have no >6-day runs');
assert.equal(janHistIssues.filter(i => i.code === 'NO_WEEKLY_OFF').length, 0, 'Dec->Jan carry-in must satisfy straddling week off');

// Hand-made 5-day history ending Dec 31 + Jan 1-2 WORK -> must flag MAX_CONSECUTIVE on 2027-01-02
const manualR = structuredClone(bestSeed.roster);
const ownerId = cSeed.staffOf.get('b01-cs')![0];
manualR.entries[ownerId]['2027-01-01'] = 'WORK';
manualR.entries[ownerId]['2027-01-02'] = 'WORK';
const fiveDayHistory = {
  [ownerId]: {
    '2026-12-27': 'WORK', '2026-12-28': 'WORK', '2026-12-29': 'WORK',
    '2026-12-30': 'WORK', '2026-12-31': 'WORK',
  },
} as const;
const consecIssues = validate(seedData, manualR, { history: fiveDayHistory });
assert.ok(consecIssues.some(i => i.code === 'MAX_CONSECUTIVE' && i.employeeId === ownerId && i.date === '2027-01-02'),
  '5-day carry-in + Jan 1-2 WORK must flag MAX_CONSECUTIVE on 2027-01-02');

// ---------- 3. 1.2 Comp-off credit ledger tests ----------
const recEmpty = reconcileCompOffCredits(seedData, bestSeed.roster, []);
assert.ok(recEmpty.earnedThisMonth.some(cr => cr.employeeId === ownerId && cr.earnedDate === '2027-01-14'),
  'Working Jan 14 on 365-day process must earn a comp-off credit');
assert.ok(recEmpty.earnedThisMonth.some(cr => cr.employeeId === ownerId && cr.earnedDate === '2027-01-26'),
  'Working Jan 26 on 365-day process must earn a comp-off credit');

const unbackedIssues = validate(seedData, bestSeed.roster, { history: decHistory, creditLedger: [] });
assert.ok(unbackedIssues.some(i => i.code === 'COMP_OFF_UNBACKED' && i.employeeId === 'e24' && i.date === '2027-01-08'),
  'Unbacked COMP_OFF on 2027-01-08 must raise COMP_OFF_UNBACKED warning');

const advanceLedger: CompOffCredit[] = [{ id: 'adv1', employeeId: 'e24', earnedDate: '2027-01-14', expiryDate: '2027-02-13' }];
const advIssues = validate(seedData, bestSeed.roster, { history: decHistory, creditLedger: advanceLedger });
assert.ok(advIssues.some(i => i.code === 'COMP_OFF_IN_ADVANCE' && i.employeeId === 'e24' && i.date === '2027-01-08'),
  'COMP_OFF taken before earnedDate must raise COMP_OFF_IN_ADVANCE warning');

const validLedger: CompOffCredit[] = [{ id: 'dec1', employeeId: 'e24', earnedDate: '2026-12-25', expiryDate: '2027-01-24' }];
const backedIssues = validate(seedData, bestSeed.roster, { history: decHistory, creditLedger: validLedger });
assert.ok(!backedIssues.some(i => (i.code === 'COMP_OFF_UNBACKED' || i.code === 'COMP_OFF_IN_ADVANCE') && i.employeeId === 'e24'),
  'Valid prior credit must clear COMP_OFF warning for e24');

// Verify e24 got a separate WEEKLY_OFF in week of 2027-01-08 (COMP_OFF does not satisfy weekly-off quota)
const wk08 = monthDates('2027-01').filter(d => weekStart(d) === '2027-01-04');
assert.ok(wk08.some(d => bestSeed.roster.entries['e24'][d] === 'WEEKLY_OFF'),
  'e24 with COMP_OFF on Jan 8 must still receive a separate WEEKLY_OFF that week');

// ---------- 4. 1.4 Fairness stats manual verification ----------
const fairness = computeFairnessStats(seedData, bestSeed.roster, { history: decHistory });
const fOwner = fairness.employees.find(e => e.employeeId === ownerId)!;
const manualOwnerWork = monthDates('2027-01').filter(d => bestSeed.roster.entries[ownerId][d] === 'WORK').length;
const manualOwnerOff = monthDates('2027-01').filter(d => bestSeed.roster.entries[ownerId][d] === 'WEEKLY_OFF').length;
assert.equal(fOwner.workingDays, manualOwnerWork);
assert.equal(fOwner.weeklyOffs, manualOwnerOff);
const fE24 = fairness.employees.find(e => e.employeeId === 'e24')!;
assert.equal(fE24.compOffDays, 1);

// ---------- 5. 1.5 / 1.6 Base-plus-log exact round-trip invariants ----------
const managed0 = createManagedRoster(bestSeed.roster);
const chA = { id: 'chg-A', type: 'LEAVE' as const, leave: { employeeId: ownerId, date: '2027-01-12', type: 'PLANNED' as const } };
const chB = { id: 'chg-B', type: 'LEAVE' as const, leave: { employeeId: 'e08', date: '2027-01-15', type: 'PLANNED' as const } };

const stepA = addRosterChange(seedData, managed0, chA);
const afterRemoveA = removeRosterChange(seedData, stepA.managed, 'chg-A');
assert.equal(JSON.stringify(afterRemoveA.roster), JSON.stringify(managed0.base),
  'Invariant 1: Add leave A and immediately remove A must produce identical roster');

const stepAB = addRosterChange(seedData, stepA.managed, chB);
const afterRemoveAFromAB = removeRosterChange(seedData, stepAB.managed, 'chg-A');
const onlyB = addRosterChange(seedData, managed0, chB);
assert.equal(JSON.stringify(afterRemoveAFromAB.roster), JSON.stringify(onlyB.roster),
  'Invariant 2: Add A, add B, remove A must equal applying only B to base');

// ---------- 6. 1.6 Randomized Stress Test Suite ----------
const sizes = [30, 35, 50, 75, 100];
const seeds = [101, 202, 303];
const times: number[] = [];
let totalCases = 0, totalGaps = 0, totalUnexplained = 0, improvedCases = 0;

for (const sz of sizes) {
  for (const sd of seeds) {
    totalCases++;
    const ds = buildRandomDataset(sd + sz * 17, sz);
    const t0 = Date.now();
    const res = generateBestRoster(ds, '2027-01', { seed: sd, restarts: 8, timeLimitMs: 10_000 });
    times.push(Date.now() - t0);

    const repWinner = generateRosterFromSeed(ds, '2027-01', sd, res.restartUsed);
    assert.equal(JSON.stringify(repWinner.entries), JSON.stringify(res.roster.entries), `Determinism failed for size=${sz}, seed=${sd}`);
    assert.equal(JSON.stringify(repWinner.covers), JSON.stringify(res.roster.covers), `Determinism covers failed for size=${sz}, seed=${sd}`);
    assert.ok(compareRosterScores(res.bestScore, res.baselineScore) <= 0, `Best worse than baseline for size=${sz}, seed=${sd}`);
    if (res.improved) improvedCases++;

    const issues = validate(ds, res.roster);
    const workOnLeave = issues.filter(i => i.code === 'WORK_ON_LEAVE' || i.code === 'COVER_INVALID');
    assert.equal(workOnLeave.length, 0, `Invalid work/cover for size=${sz}, seed=${sd}`);
    assertCoverCapOrRelaxed(ds, res.roster, `size=${sz},seed=${sd}`);

    const ctx = new Ctx(ds);
    const gaps = issues.filter(i => i.code === 'COVERAGE_GAP');
    totalGaps += gaps.length;
    const unexplained = gaps.filter(g => {
      const staff = ctx.staffOf.get(g.processId!)!;
      const hasLeave = staff.some(e => ['LEAVE', 'COMP_OFF'].includes(res.roster.entries[e]?.[g.date!]));
      const hasNote = res.roster.notes.some(n => n.includes('Could not'));
      return !hasLeave && !hasNote;
    });
    totalUnexplained += unexplained.length;
    assert.equal(unexplained.length, 0, `Unexplained gap for size=${sz}, seed=${sd}`);

    // Round-trip leave invariant on random dataset
    const firstOp = ds.employees.find(e => !e.isLead && ctx.procsOf.get(e.id)!.length)!;
    const m0 = createManagedRoster(res.roster);
    const l1 = { id: 'rnd-1', type: 'LEAVE' as const, leave: { employeeId: firstOp.id, date: '2027-01-13', type: 'PLANNED' as const } };
    const r1 = addRosterChange(ds, m0, l1);
    const r2 = removeRosterChange(ds, r1.managed, 'rnd-1');
    assert.equal(JSON.stringify(r2.roster), JSON.stringify(m0.base), `Round-trip failed for size=${sz}, seed=${sd}`);
  }
}

// ---------- 7. Deliberately impossible case (sole 365-day owner, no pod mates) ----------
const impossible: Dataset = {
  pods: [{ id: 'pod1', name: 'Solo Pod', leadId: 'lead1' }],
  employees: [
    { id: 'lead1', name: 'Lead One', podId: 'pod1', isLead: true },
    { id: 'solo1', name: 'Solo Owner', podId: 'pod1', isLead: false, preferredOff: 0 },
  ],
  brands: [{ id: 'b1', name: 'AlwaysOn' }],
  processes: [{ id: 'b1-cs', brandId: 'b1', name: 'CS', calendar: 'ALL_365', minStaff: 1 }],
  assignments: [{ employeeId: 'solo1', processId: 'b1-cs' }],
  holidays: [],
  leaves: [],
  settings: { ...seedData.settings },
};
const impRes = generateBestRoster(impossible, '2027-01', { seed: 1, restarts: 5 });
const impIssues = validate(impossible, impRes.roster);
assert.ok(impIssues.some(i => i.severity === 'ERROR'), 'Impossible sole 365-day owner with no pod mates must never validate cleanly');

// ---------- 8. 1.7 Pinned fixedWeeklyOff conflict test ----------
const pinnedDs: Dataset = {
  ...impossible,
  employees: [
    { id: 'lead1', name: 'Lead One', podId: 'pod1', isLead: true },
    { id: 'solo1', name: 'Ravi', podId: 'pod1', isLead: false, fixedWeeklyOff: 1 }, // Mon pinned off
  ],
};
const pinRoster = generateRoster(pinnedDs, '2027-01');
const pinIssues = validate(pinnedDs, pinRoster);
assert.ok(
  pinIssues.some(i => i.code === 'COVERAGE_GAP' && i.message.includes('pinned off for Ravi')),
  'Pinned off vs coverage conflict must keep the pin and flag COVERAGE_GAP with clear explanation',
);

times.sort((a, b) => a - b);
const medianMs = times[Math.floor(times.length / 2)];
const worstMs = times[times.length - 1];

console.log('=== PHASE 1 STRESS & INVARIANT REPORT ===');
console.log(`Seed baseline score: ${JSON.stringify(bestSeed.baselineScore)}`);
console.log(`Seed best score:     ${JSON.stringify(bestSeed.bestScore)} (restart #${bestSeed.restartUsed}/${bestSeed.runsCompleted}, improved=${bestSeed.improved})`);
console.log(`Random stress cases: ${totalCases} (30..100 employees) | total gaps: ${totalGaps} | unexplained gaps: ${totalUnexplained}`);
console.log(`Restart improvements: ${improvedCases}/${totalCases} | runtime median: ${medianMs}ms | worst: ${worstMs}ms`);
console.log(`Impossible case errors: ${impIssues.filter(i => i.severity === 'ERROR').length} (notes: ${impRes.roster.notes.length})`);
console.log('PASS');
