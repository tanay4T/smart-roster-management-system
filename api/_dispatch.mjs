// src/server-dispatch.ts
import { createClient } from "@supabase/supabase-js";

// src/contracts.ts
var ERROR_STATUS = {
  BAD_INPUT: 400,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  PUBLISHED_LOCKED: 409,
  INFEASIBLE_REQUEST: 422,
  TIME_BUDGET: 200,
  INTERNAL: 500
};

// src/engine.ts
var parse = (d) => /* @__PURE__ */ new Date(d + "T00:00:00Z");
var dow = (d) => parse(d).getUTCDay();
var DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function addDays(d, n) {
  const x = parse(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function monthDates(month) {
  const [y, m] = month.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}
var weekStart = (d) => addDays(d, -((dow(d) + 6) % 7));
function weeksOf(dates) {
  const m = /* @__PURE__ */ new Map();
  for (const d of dates) {
    const k = weekStart(d);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(d);
  }
  return m;
}
var satisfiesWeeklyOff = (s) => s === "WEEKLY_OFF" || s === "LEAVE";
function extractCarryInHistory(roster, days = 6) {
  const dates = monthDates(roster.month).slice(-days);
  const history = {};
  for (const [empId, entries] of Object.entries(roster.entries)) {
    const slice = {};
    for (const d of dates) if (entries[d]) slice[d] = entries[d];
    if (Object.keys(slice).length) history[empId] = slice;
  }
  return history;
}
function getCarryIn(history, empId, month) {
  const firstDay = `${month}-01`;
  const firstWk = weekStart(firstDay);
  const empHist = history?.[empId];
  let carryRun = 0;
  for (let offset = 1; offset <= 6; offset++) {
    const d = addDays(firstDay, -offset);
    if (empHist?.[d] === "WORK") carryRun++;
    else break;
  }
  const prevWeekDays = [];
  let prevWeekOffCount = 0;
  let lastOffDow;
  for (let offset = 6; offset >= 1; offset--) {
    const d = addDays(firstDay, -offset);
    const st = empHist?.[d];
    if (!st) continue;
    if (st === "WEEKLY_OFF") lastOffDow = dow(d);
    if (weekStart(d) === firstWk) {
      prevWeekDays.push(d);
      if (satisfiesWeeklyOff(st)) prevWeekOffCount++;
    }
  }
  return { carryRun, prevWeekDays, prevWeekOffCount, lastOffDow };
}
var Ctx = class {
  constructor(data) {
    this.data = data;
    this.hol = new Set(data.holidays.map((h) => h.date));
    data.brands.filter((b) => b.active !== false).forEach((b) => {
      this.brandById.set(b.id, b);
      this.brandStaff.set(b.id, /* @__PURE__ */ new Set());
    });
    this.activeProcesses = data.processes.filter((p) => p.active !== false && this.brandById.has(p.brandId));
    this.activeEmployees = data.employees.filter((e) => e.active !== false);
    this.activeProcesses.forEach((p) => {
      this.procById.set(p.id, p);
      this.staffOf.set(p.id, []);
    });
    this.activeEmployees.forEach((e) => {
      this.empById.set(e.id, e);
      this.procsOf.set(e.id, []);
    });
    for (const a of data.assignments) {
      const e = this.empById.get(a.employeeId), p = this.procById.get(a.processId);
      if (!e || !p) continue;
      if (e.isLead && !data.settings.leadsCountForCoverage) continue;
      this.staffOf.get(p.id).push(e.id);
      this.procsOf.get(e.id).push(p);
      this.brandStaff.get(p.brandId)?.add(e.id);
    }
    for (const l of data.leaves) {
      if (!this.leaveOf.has(l.employeeId)) this.leaveOf.set(l.employeeId, /* @__PURE__ */ new Map());
      this.leaveOf.get(l.employeeId).set(l.date, l.type);
    }
  }
  data;
  hol;
  activeEmployees;
  activeProcesses;
  procById = /* @__PURE__ */ new Map();
  empById = /* @__PURE__ */ new Map();
  brandById = /* @__PURE__ */ new Map();
  staffOf = /* @__PURE__ */ new Map();
  // process -> coverage-eligible employees
  procsOf = /* @__PURE__ */ new Map();
  // employee -> processes
  brandStaff = /* @__PURE__ */ new Map();
  // brand -> coverage-eligible employees
  leaveOf = /* @__PURE__ */ new Map();
  /** Operating calendar: does the CLIENT need this process on this date? */
  operating(p, d) {
    if (p.calendar === "ALL_365") return true;
    if (this.hol.has(d)) return false;
    if (p.calendar === "EXCEPT_SUN_PH") return dow(d) !== 0;
    return true;
  }
  /** Demand grid: headcount required for process p on date d. */
  required(p, d) {
    return this.operating(p, d) ? p.minStaffByWeekday?.[dow(d)] ?? p.minStaff : 0;
  }
  /** Is the employee needed on this day (any of their processes operating)? */
  needed(empId, d) {
    const ps = this.procsOf.get(empId);
    if (!ps.length) return !this.hol.has(d) && dow(d) !== 0;
    return ps.some((p) => this.required(p, d) > 0);
  }
  label(p) {
    return `${this.brandById.get(p.brandId)?.name} \xB7 ${p.name}`;
  }
  name(id) {
    return this.empById.get(id)?.name ?? id;
  }
};
function working(c, r, pid, d) {
  let n = 0;
  for (const e of c.staffOf.get(pid)) if (r.entries[e]?.[d] === "WORK") n++;
  for (const cv of r.covers) if (cv.processId === pid && cv.date === d && r.entries[cv.employeeId]?.[d] === "WORK") n++;
  return n;
}
function coverCandidates(c, r, p, d, pending, banned, weekCapRelax = 0, rng) {
  const s = c.data.settings;
  const wk = weekStart(d);
  const weekCap = s.maxCoversPerWeek + weekCapRelax;
  const brandEmps = c.brandStaff.get(p.brandId) ?? /* @__PURE__ */ new Set();
  const pods2 = new Set([...brandEmps].map((id) => c.empById.get(id).podId));
  const monthTotal = /* @__PURE__ */ new Map();
  const weekTotal = /* @__PURE__ */ new Map();
  const dayTotal = /* @__PURE__ */ new Map();
  for (const cv of r.covers) {
    monthTotal.set(cv.employeeId, (monthTotal.get(cv.employeeId) || 0) + 1);
    if (weekStart(cv.date) === wk) weekTotal.set(cv.employeeId, (weekTotal.get(cv.employeeId) || 0) + 1);
    if (cv.date === d) dayTotal.set(cv.employeeId, (dayTotal.get(cv.employeeId) || 0) + 1);
  }
  for (const cv of pending) {
    monthTotal.set(cv.employeeId, (monthTotal.get(cv.employeeId) || 0) + 1);
    if (weekStart(cv.date) === wk) weekTotal.set(cv.employeeId, (weekTotal.get(cv.employeeId) || 0) + 1);
    dayTotal.set(cv.employeeId, (dayTotal.get(cv.employeeId) || 0) + 1);
  }
  const out = [];
  for (const e of c.activeEmployees) {
    if (e.isLead && !s.leadsCountForCoverage) continue;
    if (r.entries[e.id]?.[d] !== "WORK") continue;
    if (c.staffOf.get(p.id).includes(e.id) || banned.includes(e.id)) continue;
    const today = dayTotal.get(e.id) || 0;
    if (today >= s.maxCoversPerDay) continue;
    const wkCount = weekTotal.get(e.id) || 0;
    if (wkCount >= weekCap) continue;
    const sameBrand = brandEmps.has(e.id), samePod = pods2.has(e.podId);
    if (s.coverScope === "POD" && !sameBrand && !samePod) continue;
    const load = c.procsOf.get(e.id).filter((x) => c.required(x, d) > 0).length;
    const mCount = monthTotal.get(e.id) || 0;
    out.push({
      id: e.id,
      rank: (sameBrand ? 0 : samePod ? 1 : 2) * 1e6 + wkCount * 1e4 + mCount * 100 + load,
      tie: rng ? rng() : 0
    });
  }
  return out.sort((a, b) => a.rank - b.rank || a.tie - b.tie).map((x) => x.id);
}
function planOff(c, r, empId, d, allowCover, weekCapRelax = 0, rng) {
  const picks = [];
  let minSlack = 2;
  for (const p of c.procsOf.get(empId)) {
    const req = c.required(p, d);
    if (!req) continue;
    let have = working(c, r, p.id, d) - 1;
    while (have < req) {
      if (!allowCover) return null;
      const cand = coverCandidates(c, r, p, d, picks, [empId], weekCapRelax, rng)[0];
      if (!cand) return null;
      picks.push({ employeeId: cand, processId: p.id, date: d });
      have++;
    }
    minSlack = Math.min(minSlack, have - req);
  }
  return { covers: picks, minSlack };
}
function generateRoster(data, month, opts = {}) {
  const autoCover = opts.autoCover ?? true;
  const c = new Ctx(data), s = data.settings, dates = monthDates(month);
  const r = { month, entries: {}, covers: [], notes: [] };
  for (const e of c.activeEmployees) {
    r.entries[e.id] = {};
    for (const d of dates) {
      const lv = c.leaveOf.get(e.id)?.get(d);
      r.entries[e.id][d] = lv ? lv === "COMP_OFF" ? "COMP_OFF" : "LEAVE" : c.needed(e.id, d) ? "WORK" : c.hol.has(d) ? "HOLIDAY" : "WEEKLY_OFF";
    }
  }
  const tight = (id) => Math.min(...c.procsOf.get(id).map((p) => c.staffOf.get(p.id).length - Math.max(0, ...dates.map((d) => c.required(p, d)))));
  const empTie = /* @__PURE__ */ new Map();
  for (const e of c.activeEmployees) empTie.set(e.id, opts.rng ? opts.rng() : 0);
  const order = c.activeEmployees.filter((e) => c.procsOf.get(e.id).length).sort((a, b) => tight(a.id) - tight(b.id) || empTie.get(a.id) - empTie.get(b.id));
  const lastDow = /* @__PURE__ */ new Map();
  const firstWk = weekStart(dates[0]);
  for (const e of order) {
    const ci = getCarryIn(opts.history, e.id, month);
    if (ci.lastOffDow !== void 0) lastDow.set(e.id, ci.lastOffDow);
  }
  const commitCovers = (covers, ownerName) => {
    for (const cv of covers) {
      r.covers.push(cv);
      r.notes.push(`Auto-cover: ${c.name(cv.employeeId)} covers ${c.label(c.procById.get(cv.processId))} on ${cv.date} while ${ownerName} is off.`);
      const wk = weekStart(cv.date);
      const wkCount = r.covers.filter((x) => x.employeeId === cv.employeeId && weekStart(x.date) === wk).length;
      if (wkCount > s.maxCoversPerWeek) {
        r.notes.push(`Cover cap relaxed for ${c.name(cv.employeeId)} (${cv.employeeId}) in week of ${wk}: ${wkCount} covers (cap ${s.maxCoversPerWeek}) to cover ${c.label(c.procById.get(cv.processId))} on ${cv.date}.`);
      }
    }
  };
  for (const [wk, days] of weeksOf(dates)) {
    for (const e of order) {
      if (e.fixedWeeklyOff === void 0) continue;
      const ci = wk === firstWk ? getCarryIn(opts.history, e.id, month) : null;
      const totalDays = days.length + (ci ? ci.prevWeekDays.length : 0);
      if (totalDays < s.minDaysForQuota) continue;
      const pinnedDay = days.find((d) => dow(d) === e.fixedWeeklyOff);
      if (!pinnedDay || r.entries[e.id][pinnedDay] !== "WORK") continue;
      let chosen = null;
      for (const relax of autoCover ? [0, 1] : [0]) {
        const plan = planOff(c, r, e.id, pinnedDay, autoCover, relax, opts.rng);
        if (plan) {
          chosen = { covers: plan.covers };
          break;
        }
      }
      r.entries[e.id][pinnedDay] = "WEEKLY_OFF";
      lastDow.set(e.id, e.fixedWeeklyOff);
      if (chosen) {
        commitCovers(chosen.covers, e.name);
      } else {
        r.notes.push(`Pinned weekly off on ${DAY[e.fixedWeeklyOff]} (${pinnedDay}) for ${e.name} leaves a coverage gap; needs manager review.`);
      }
    }
  }
  for (const [wk, days] of weeksOf(dates)) {
    for (const e of order) {
      const ci = wk === firstWk ? getCarryIn(opts.history, e.id, month) : null;
      const totalDays = days.length + (ci ? ci.prevWeekDays.length : 0);
      if (totalDays < s.minDaysForQuota) continue;
      const prevRest = ci ? ci.prevWeekOffCount : 0;
      let need = s.weeklyOffs - (prevRest + days.filter((d) => satisfiesWeeklyOff(r.entries[e.id][d])).length);
      while (need > 0) {
        let best = null;
        for (const relax of autoCover ? [0, 1] : [0]) {
          for (const d of days) {
            if (r.entries[e.id][d] !== "WORK") continue;
            if (r.covers.some((cv) => cv.employeeId === e.id && cv.date === d)) continue;
            const plan = planOff(c, r, e.id, d, autoCover, relax, opts.rng);
            if (!plan) continue;
            const jitter = opts.rng ? (opts.rng() - 0.5) * 0.5 : 0;
            const score = -plan.covers.length * 10 + plan.minSlack + (e.preferredOff === dow(d) ? 2 : 0) + (lastDow.get(e.id) === dow(d) ? 3 : 0) + jitter;
            if (!best || score > best.score) best = { d, score, covers: plan.covers };
          }
          if (best) break;
        }
        if (!best) {
          r.notes.push(`Could not place weekly off for ${e.name} in week of ${days[0]}; needs manager decision.`);
          break;
        }
        r.entries[e.id][best.d] = "WEEKLY_OFF";
        lastDow.set(e.id, dow(best.d));
        commitCovers(best.covers, e.name);
        need--;
      }
    }
  }
  for (const e of order) {
    const carryRun = getCarryIn(opts.history, e.id, month).carryRun;
    for (let guard = 0; guard < 10; guard++) {
      let i = 0, fix = null, found = false;
      while (i < dates.length) {
        if (r.entries[e.id][dates[i]] !== "WORK") {
          i++;
          continue;
        }
        let j = i;
        while (j < dates.length && r.entries[e.id][dates[j]] === "WORK") j++;
        const carry = i === 0 ? carryRun : 0;
        const L = carry + (j - i);
        if (L > s.maxConsecutive) {
          found = true;
          for (const relax of autoCover ? [0, 1] : [0]) {
            for (let k = 0; k < j - i; k++) {
              const d = dates[i + k];
              if (r.covers.some((cv) => cv.employeeId === e.id && cv.date === d)) continue;
              const plan = planOff(c, r, e.id, d, autoCover, relax, opts.rng);
              if (!plan) continue;
              const pos = carry + k;
              const jitter = opts.rng ? (opts.rng() - 0.5) * 0.5 : 0;
              const score = -plan.covers.length * 10 - Math.max(pos, L - pos - 1) + jitter;
              if (!fix || score > fix.score) fix = { d, score, covers: plan.covers };
            }
            if (fix) break;
          }
          break;
        }
        i = j;
      }
      if (!found) break;
      if (!fix) {
        r.notes.push(`Could not break a >${s.maxConsecutive}-day working run for ${e.name}; needs manager decision.`);
        break;
      }
      r.entries[e.id][fix.d] = "WEEKLY_OFF";
      r.notes.push(`Extra rest day for ${e.name} on ${fix.d} to respect max ${s.maxConsecutive} consecutive days.`);
      commitCovers(fix.covers, e.name);
    }
  }
  return r;
}
function suggestSafeCompOffDays(data, r, employeeId, afterDate, expiryDate) {
  const c = new Ctx(data);
  const dates = monthDates(r.month);
  const noCover = [];
  const withCover = [];
  for (const d of dates) {
    if (d <= afterDate || d > expiryDate) continue;
    if (r.entries[employeeId]?.[d] !== "WORK") continue;
    if (r.covers.some((cv) => cv.employeeId === employeeId && cv.date === d)) continue;
    const p0 = planOff(c, r, employeeId, d, false);
    if (p0) {
      noCover.push(d);
      continue;
    }
    const p1 = planOff(c, r, employeeId, d, true);
    if (p1) withCover.push(d);
  }
  return [...noCover, ...withCover];
}
function reconcileCompOffCredits(data, r, ledger = []) {
  const c = new Ctx(data), s = data.settings, dates = monthDates(r.month);
  const monthStart = dates[0], monthEnd = dates[dates.length - 1];
  const holName = new Map(data.holidays.map((h) => [h.date, h.name]));
  const updatedLedger = ledger.map((cr) => ({
    ...cr,
    usedDate: cr.usedDate && cr.usedDate >= monthStart && cr.usedDate <= monthEnd ? void 0 : cr.usedDate
  }));
  const earnedThisMonth = [];
  if (s.compOffPolicy !== "NONE" && s.compOffEarnOnHoliday) {
    for (const e of data.employees) {
      for (const d of dates) {
        if (!c.hol.has(d) || r.entries[e.id]?.[d] !== "WORK") continue;
        const already = updatedLedger.some((cr) => cr.employeeId === e.id && cr.earnedDate === d);
        const credit = {
          id: `credit:${e.id}:${d}`,
          employeeId: e.id,
          earnedDate: d,
          expiryDate: addDays(d, s.compOffExpiryDays),
          reason: holName.get(d) ?? "Public Holiday"
        };
        earnedThisMonth.push(credit);
        if (!already) updatedLedger.push(credit);
      }
    }
  }
  const usedCredits = [];
  const byEmp = /* @__PURE__ */ new Map();
  for (const cr of updatedLedger) {
    if (!byEmp.has(cr.employeeId)) byEmp.set(cr.employeeId, []);
    byEmp.get(cr.employeeId).push(cr);
  }
  for (const list of byEmp.values()) list.sort((a, b) => a.earnedDate.localeCompare(b.earnedDate));
  for (const e of data.employees) {
    const credits = byEmp.get(e.id) ?? [];
    for (const d of dates) {
      if (r.entries[e.id]?.[d] !== "COMP_OFF") continue;
      const backed = credits.find((cr) => !cr.usedDate && cr.earnedDate <= d && d <= cr.expiryDate);
      if (backed) {
        backed.usedDate = d;
        usedCredits.push({ employeeId: e.id, date: d, credit: backed, status: "BACKED" });
        continue;
      }
      const advance = credits.find((cr) => !cr.usedDate && cr.earnedDate > d && d <= cr.expiryDate);
      if (advance) {
        advance.usedDate = d;
        usedCredits.push({ employeeId: e.id, date: d, credit: advance, status: "IN_ADVANCE" });
        continue;
      }
      usedCredits.push({ employeeId: e.id, date: d, status: "UNBACKED" });
    }
  }
  const expiringCutoff = addDays(monthEnd, 7);
  const expiringCredits = [];
  for (const cr of updatedLedger) {
    if (cr.usedDate) continue;
    if (cr.expiryDate >= monthStart && cr.expiryDate <= expiringCutoff) {
      expiringCredits.push({
        credit: cr,
        suggestedDays: suggestSafeCompOffDays(data, r, cr.employeeId, cr.earnedDate, cr.expiryDate)
      });
    }
  }
  return { earnedThisMonth, updatedLedger, usedCredits, expiringCredits };
}
function validate(data, r, opts = {}) {
  const c = new Ctx(data), s = data.settings, dates = monthDates(r.month), issues = [];
  const weeks = weeksOf(dates);
  const firstWk = weekStart(dates[0]);
  if (!opts.history) {
    issues.push({
      id: `NO_PREV_HISTORY:${r.month}`,
      severity: "INFO",
      code: "NO_PREV_HISTORY",
      message: "No previous month roster provided; cross-month consecutive-day and first-week checks assumed OK."
    });
  }
  for (const p of c.activeProcesses) {
    const staff = c.staffOf.get(p.id);
    let worst = 0;
    for (const [, days] of weeks) if (days.length === 7) worst = Math.max(worst, days.reduce((a, d) => a + c.required(p, d), 0));
    if (worst > 0 && staff.length === 0)
      issues.push({ id: `NO_STAFF:${p.id}`, severity: "ERROR", code: "NO_STAFF", processId: p.id, message: `${c.label(p)} needs coverage but has no assigned employee.` });
    else if (worst > staff.length * (7 - s.weeklyOffs))
      issues.push({
        id: `STRUCTURAL:${p.id}`,
        severity: "WARNING",
        code: "STRUCTURAL",
        processId: p.id,
        message: `${c.label(p)} needs ${worst} person-days/week but ${staff.length} assigned employee(s) can give only ${staff.length * (7 - s.weeklyOffs)} after weekly offs. Needs a dedicated backup, an extra hire or a comp-off plan.`
      });
  }
  for (const d of dates) for (const p of c.activeProcesses) {
    const req = c.required(p, d);
    if (!req) continue;
    const have = working(c, r, p.id, d);
    if (have >= req) continue;
    const staff = c.staffOf.get(p.id);
    const away = staff.filter((e) => r.entries[e]?.[d] !== "WORK").map((e) => `${c.name(e)} (${r.entries[e]?.[d]})`);
    const pinnedCause = staff.map((eid) => c.empById.get(eid)).filter((e) => e.fixedWeeklyOff === dow(d) && r.entries[e.id]?.[d] === "WEEKLY_OFF");
    const pinPrefix = pinnedCause.length ? `${DAY[dow(d)]} is pinned off for ${pinnedCause.map((e) => e.name).join(", ")}, but ${c.label(p)} needs coverage that day. ` : "";
    issues.push({
      id: `COVERAGE_GAP:${p.id}:${d}`,
      severity: "ERROR",
      code: "COVERAGE_GAP",
      processId: p.id,
      date: d,
      message: pinPrefix + `${c.label(p)} needs ${req} on ${d} (${DAY[dow(d)]}) but only ${have} working. ` + (staff.length ? `Unavailable: ${away.join(", ")}.` : "No employee is assigned."),
      suggestions: opts.includeSuggestions === false ? void 0 : suggestFixes(data, r, p.id, d)
    });
  }
  for (const l of data.leaves) if (c.empById.has(l.employeeId) && r.entries[l.employeeId]?.[l.date] === "WORK")
    issues.push({
      id: `WORK_ON_LEAVE:${l.employeeId}:${l.date}`,
      severity: "ERROR",
      code: "WORK_ON_LEAVE",
      employeeId: l.employeeId,
      date: l.date,
      message: `${c.name(l.employeeId)} is marked WORK on ${l.date} but has approved ${l.type}.`
    });
  for (const e of c.activeEmployees) {
    const ci = getCarryIn(opts.history, e.id, r.month);
    for (const [wk, days] of weeks) {
      const isFirst = wk === firstWk;
      const totalDays = days.length + (isFirst ? ci.prevWeekDays.length : 0);
      if (totalDays < s.minDaysForQuota) continue;
      const rest = (isFirst ? ci.prevWeekOffCount : 0) + days.filter((d) => satisfiesWeeklyOff(r.entries[e.id][d])).length;
      if (rest < s.weeklyOffs)
        issues.push({
          id: `NO_WEEKLY_OFF:${e.id}:${days[0]}`,
          severity: "ERROR",
          code: "NO_WEEKLY_OFF",
          employeeId: e.id,
          date: days[0],
          message: `${e.name} has ${rest} rest day(s) in the week of ${wk} (needs ${s.weeklyOffs}).`
        });
    }
    let run = ci.carryRun, flagged = false;
    for (const d of dates) {
      if (r.entries[e.id][d] === "WORK") {
        run++;
        if (run > s.maxConsecutive && !flagged) {
          flagged = true;
          issues.push({
            id: `MAX_CONSECUTIVE:${e.id}:${d}`,
            severity: "ERROR",
            code: "MAX_CONSECUTIVE",
            employeeId: e.id,
            date: d,
            message: `${e.name} works more than ${s.maxConsecutive} consecutive days (reaches ${run} on ${d}).`
          });
        }
      } else {
        run = 0;
        flagged = false;
      }
    }
    let heavy = 0;
    for (const d of dates) if (r.entries[e.id][d] === "WORK") {
      const sole = c.procsOf.get(e.id).filter((p) => c.required(p, d) > 0 && working(c, r, p.id, d) === 1).length;
      if (sole >= s.soleOwnerWarnAt) heavy++;
    }
    if (heavy) issues.push({
      id: `OVERLOAD:${e.id}`,
      severity: "WARNING",
      code: "OVERLOAD",
      employeeId: e.id,
      message: `${e.name} is the only person on ${s.soleOwnerWarnAt}+ processes on ${heavy} day(s).`
    });
    if (e.preferredOff !== void 0) {
      let full = 0, hit = 0;
      for (const [wk, days] of weeks) {
        const totalDays = days.length + (wk === firstWk ? ci.prevWeekDays.length : 0);
        if (totalDays < s.minDaysForQuota) continue;
        full++;
        const hitCur = days.some((d) => dow(d) === e.preferredOff && satisfiesWeeklyOff(r.entries[e.id][d]));
        const hitPrev = wk === firstWk && ci.prevWeekDays.some((d) => dow(d) === e.preferredOff && satisfiesWeeklyOff(opts.history[e.id][d]));
        if (hitCur || hitPrev) hit++;
      }
      if (full && hit < full) issues.push({
        id: `PREFERENCE:${e.id}`,
        severity: "WARNING",
        code: "PREFERENCE",
        employeeId: e.id,
        message: `${e.name} prefers ${DAY[e.preferredOff]} off: honoured in ${hit}/${full} weeks (coverage takes priority).`
      });
    }
  }
  const coverByWeek = /* @__PURE__ */ new Map();
  const coverByDay = /* @__PURE__ */ new Map();
  for (const cv of r.covers) {
    const p = c.procById.get(cv.processId);
    if (r.entries[cv.employeeId]?.[cv.date] !== "WORK")
      issues.push({
        id: `COVER_INVALID:${cv.employeeId}:${cv.processId}:${cv.date}`,
        severity: "ERROR",
        code: "COVER_INVALID",
        employeeId: cv.employeeId,
        processId: cv.processId,
        date: cv.date,
        message: `${c.name(cv.employeeId)} is booked to cover ${c.label(p)} on ${cv.date} but is not working that day.`
      });
    else issues.push({
      id: `COVER_USED:${cv.employeeId}:${cv.processId}:${cv.date}`,
      severity: "INFO",
      code: "COVER_USED",
      employeeId: cv.employeeId,
      processId: cv.processId,
      date: cv.date,
      message: `${c.name(cv.employeeId)} covers ${c.label(p)} on ${cv.date}. Review and approve.`
    });
    const wk = weekStart(cv.date);
    const wkKey = `${cv.employeeId}\0${wk}`;
    const prevW = coverByWeek.get(wkKey);
    coverByWeek.set(wkKey, { employeeId: cv.employeeId, week: wk, count: (prevW?.count ?? 0) + 1 });
    const dayKey = `${cv.employeeId}\0${cv.date}`;
    const prevD = coverByDay.get(dayKey);
    coverByDay.set(dayKey, { employeeId: cv.employeeId, date: cv.date, count: (prevD?.count ?? 0) + 1 });
  }
  for (const { employeeId: empId, week: wk, count } of coverByWeek.values()) {
    if (count <= s.maxCoversPerWeek) continue;
    issues.push({
      id: `COVER_CAP_EXCEEDED:${empId}:${wk}`,
      severity: "WARNING",
      code: "COVER_CAP_EXCEEDED",
      employeeId: empId,
      date: wk,
      message: `${c.name(empId)} has ${count} cover bookings in week of ${wk} (weekly cap: ${s.maxCoversPerWeek}).`
    });
  }
  for (const { employeeId: empId, date: d, count } of coverByDay.values()) {
    if (count <= s.maxCoversPerDay) continue;
    issues.push({
      id: `COVER_DAY_CAP_EXCEEDED:${empId}:${d}`,
      severity: "WARNING",
      code: "COVER_DAY_CAP_EXCEEDED",
      employeeId: empId,
      date: d,
      message: `${c.name(empId)} has ${count} cover bookings on ${d} (daily cap: ${s.maxCoversPerDay}).`
    });
  }
  if (!opts.creditLedger) {
    const hasCompOff = data.employees.some((e) => dates.some((d) => r.entries[e.id]?.[d] === "COMP_OFF"));
    if (hasCompOff) {
      issues.push({
        id: `COMP_OFF_LEDGER_MISSING:${r.month}`,
        severity: "INFO",
        code: "COMP_OFF_LEDGER_MISSING",
        message: "Comp-off credit ledger not provided; credit balance unknown."
      });
    }
  } else {
    const rec = reconcileCompOffCredits(data, r, opts.creditLedger);
    for (const u of rec.usedCredits) {
      if (u.status === "UNBACKED") {
        issues.push({
          id: `COMP_OFF_UNBACKED:${u.employeeId}:${u.date}`,
          severity: "WARNING",
          code: "COMP_OFF_UNBACKED",
          employeeId: u.employeeId,
          date: u.date,
          message: `${c.name(u.employeeId)} has COMP_OFF on ${u.date} with no active comp-off credit.`
        });
      } else if (u.status === "IN_ADVANCE" && u.credit) {
        issues.push({
          id: `COMP_OFF_IN_ADVANCE:${u.employeeId}:${u.date}`,
          severity: "WARNING",
          code: "COMP_OFF_IN_ADVANCE",
          employeeId: u.employeeId,
          date: u.date,
          message: `${c.name(u.employeeId)} takes COMP_OFF on ${u.date} before credit earned on ${u.credit.earnedDate} (advance approval).`
        });
      }
    }
    for (const exp of rec.expiringCredits) {
      const hint = exp.suggestedDays.length ? ` Earliest safe day: ${exp.suggestedDays[0]}.` : "";
      issues.push({
        id: `COMP_OFF_EXPIRING:${exp.credit.employeeId}:${exp.credit.earnedDate}`,
        severity: "INFO",
        code: "COMP_OFF_EXPIRING",
        employeeId: exp.credit.employeeId,
        date: exp.credit.expiryDate,
        message: `${c.name(exp.credit.employeeId)} has an unused comp-off credit from ${exp.credit.earnedDate} expiring on ${exp.credit.expiryDate}.${hint}`
      });
    }
  }
  const rank = { ERROR: 0, WARNING: 1, INFO: 2 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.date ?? "").localeCompare(b.date ?? ""));
}
function suggestFixes(data, r, processId, date) {
  const c = new Ctx(data), p = c.procById.get(processId), out = [];
  const week = monthDates(r.month).filter((d) => weekStart(d) === weekStart(date));
  for (const eid of c.staffOf.get(processId)) {
    if (r.entries[eid]?.[date] !== "WEEKLY_OFF" || !c.needed(eid, date)) continue;
    for (const d2 of week) {
      if (d2 === date || r.entries[eid][d2] !== "WORK" || r.covers.some((cv) => cv.employeeId === eid && cv.date === d2)) continue;
      const t = structuredClone(r);
      t.entries[eid][date] = "WORK";
      if (planOff(c, t, eid, d2, false)) {
        out.push({ id: `SWAP_OFF:${processId}:${date}:${eid}:${d2}`, type: "SWAP_OFF", label: `Move ${c.name(eid)}'s weekly off from ${date} to ${d2}`, apply: { moves: [{ employeeId: eid, from: date, to: d2 }] } });
        break;
      }
    }
  }
  let cands = coverCandidates(c, r, p, date, [], [], 0);
  if (!cands.length) cands = coverCandidates(c, r, p, date, [], [], 1);
  for (const id of cands.slice(0, 3)) {
    const e = c.empById.get(id);
    out.push({ id: `COVER:${processId}:${date}:${id}`, type: "COVER", label: `Assign ${e.name} (${e.podId}) to cover ${c.label(p)} on ${date}`, apply: { covers: [{ employeeId: id, processId, date }] } });
  }
  if (!out.length) out.push({ id: `MANAGER:${processId}:${date}`, type: "MANAGER", label: "No safe automatic fix. Approve overtime/comp-off, borrow from another pod, or relax the minimum for this day." });
  return out;
}
function metricSpread(values) {
  if (!values.length) return { avg: 0, min: 0, max: 0, spread: 0 };
  const min = Math.min(...values), max = Math.max(...values);
  const avg = Math.round(values.reduce((a, b) => a + b, 0) / values.length * 100) / 100;
  return { avg, min, max, spread: max - min };
}
function scheduleGroupOf(c, e) {
  const procs = c.procsOf.get(e.id) ?? [];
  if (e.isLead && !c.data.settings.leadsCountForCoverage || !procs.length) return "LEAD";
  if (procs.some((p) => p.calendar === "ALL_365")) return "7_DAY";
  if (procs.some((p) => p.calendar === "DAILY_EXCEPT_PH")) return "6_DAY_EX_PH";
  return "6_DAY_EX_SUN_PH";
}
function computeFairnessStats(data, r, opts = {}) {
  const c = new Ctx(data), s = data.settings, dates = monthDates(r.month);
  const weeks = weeksOf(dates), firstWk = weekStart(dates[0]);
  const employees2 = data.employees.map((e) => {
    const ci = getCarryIn(opts.history, e.id, r.month);
    let workingDays = 0, weeklyOffs = 0, leaveDays = 0, compOffDays = 0, holidayDays = 0;
    let weekendRestDays = 0, sundaysWorked = 0, holidaysWorked = 0;
    let run = ci.carryRun, longestRun = 0;
    for (const d of dates) {
      const st = r.entries[e.id]?.[d] ?? "WORK";
      const dayOfWeek = dow(d);
      if (st === "WORK") {
        workingDays++;
        run++;
        if (run > longestRun) longestRun = run;
        if (dayOfWeek === 0) sundaysWorked++;
        if (c.hol.has(d)) holidaysWorked++;
      } else {
        run = 0;
        if (st === "WEEKLY_OFF") weeklyOffs++;
        else if (st === "LEAVE") leaveDays++;
        else if (st === "COMP_OFF") compOffDays++;
        else if (st === "HOLIDAY") holidayDays++;
        if (dayOfWeek === 0 || dayOfWeek === 6) weekendRestDays++;
      }
    }
    const empCovers = r.covers.filter((cv) => cv.employeeId === e.id);
    const byWeek = /* @__PURE__ */ new Map();
    for (const cv of empCovers) {
      const wk = weekStart(cv.date);
      byWeek.set(wk, (byWeek.get(wk) || 0) + 1);
    }
    const maxCoversInWeek = byWeek.size ? Math.max(...byWeek.values()) : 0;
    let preferredOffHits = 0, preferredOffWeeks = 0;
    if (e.preferredOff !== void 0) {
      for (const [wk, days] of weeks) {
        const totalDays = days.length + (wk === firstWk ? ci.prevWeekDays.length : 0);
        if (totalDays < s.minDaysForQuota) continue;
        preferredOffWeeks++;
        const hitCurrent = days.some((d) => dow(d) === e.preferredOff && satisfiesWeeklyOff(r.entries[e.id]?.[d]));
        const hitPrev = wk === firstWk && ci.prevWeekDays.some((d) => dow(d) === e.preferredOff && satisfiesWeeklyOff(opts.history[e.id][d]));
        if (hitCurrent || hitPrev) preferredOffHits++;
      }
    }
    return {
      employeeId: e.id,
      name: e.name,
      podId: e.podId,
      group: scheduleGroupOf(c, e),
      workingDays,
      weeklyOffs,
      leaveDays,
      compOffDays,
      holidayDays,
      weekendRestDays,
      sundaysWorked,
      holidaysWorked,
      coversGiven: empCovers.length,
      maxCoversInWeek,
      longestRun,
      preferredOffHits,
      preferredOffWeeks,
      preferredOffRate: preferredOffWeeks ? Math.round(preferredOffHits / preferredOffWeeks * 1e3) / 1e3 : null
    };
  });
  const groups = ["7_DAY", "6_DAY_EX_PH", "6_DAY_EX_SUN_PH", "LEAD"];
  const byGroup = groups.map((g) => {
    const list = employees2.filter((x) => x.group === g);
    if (!list.length) return null;
    return {
      group: g,
      employeeCount: list.length,
      workingDays: metricSpread(list.map((x) => x.workingDays)),
      weekendRestDays: metricSpread(list.map((x) => x.weekendRestDays)),
      maxCoversGiven: Math.max(...list.map((x) => x.coversGiven)),
      totalCoversGiven: list.reduce((a, b) => a + b.coversGiven, 0)
    };
  }).filter((x) => x !== null);
  return {
    month: r.month,
    employees: employees2,
    byGroup,
    overall: {
      workingDays: metricSpread(employees2.map((x) => x.workingDays)),
      weekendRestDays: metricSpread(employees2.map((x) => x.weekendRestDays)),
      maxCoversGiven: employees2.length ? Math.max(...employees2.map((x) => x.coversGiven)) : 0,
      totalCoversGiven: employees2.reduce((a, b) => a + b.coversGiven, 0)
    }
  };
}
function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 1831565813;
    let r = Math.imul(t ^ t >>> 15, 1 | t);
    r ^= r + Math.imul(r ^ r >>> 7, 61 | r);
    return ((r ^ r >>> 14) >>> 0) / 4294967296;
  };
}
function scoreRoster(data, r, opts = {}) {
  const issues = validate(data, r, { ...opts, includeSuggestions: false });
  const fairness = computeFairnessStats(data, r, opts);
  const hardErrors = issues.filter((i) => i.severity === "ERROR").length;
  const coversUsed = r.covers.length;
  const maxCoverLoad = fairness.overall.maxCoversGiven;
  const preferenceMisses = fairness.employees.reduce((sum, e) => sum + (e.preferredOffWeeks - e.preferredOffHits), 0);
  const workingDaysSpread = fairness.byGroup.filter((g) => g.group !== "LEAD").reduce((sum, g) => sum + g.workingDays.spread, 0);
  return { hardErrors, coversUsed, maxCoverLoad, preferenceMisses, workingDaysSpread };
}
function compareRosterScores(a, b) {
  return a.hardErrors - b.hardErrors || a.coversUsed - b.coversUsed || a.maxCoverLoad - b.maxCoverLoad || a.preferenceMisses - b.preferenceMisses || a.workingDaysSpread - b.workingDaysSpread;
}
function generateRosterFromSeed(data, month, seed, restartIndex = 0, opts = {}) {
  if (restartIndex <= 0) return generateRoster(data, month, opts);
  const rng = mulberry32(seed + Math.imul(restartIndex, 2654435761) >>> 0);
  return generateRoster(data, month, { ...opts, rng });
}
function generateBestRoster(data, month, opts = {}) {
  const seed = opts.seed ?? 42;
  const restarts = Math.max(1, opts.restarts ?? 30);
  const timeLimitMs = opts.timeLimitMs ?? 3e3;
  const vOpts = { history: opts.history, creditLedger: opts.creditLedger };
  const start = Date.now();
  const baseline = generateRoster(data, month, { autoCover: opts.autoCover, history: opts.history });
  const baselineScore = scoreRoster(data, baseline, vOpts);
  let best = baseline;
  let bestScore = baselineScore;
  let restartUsed = 0;
  let runsCompleted = 1;
  for (let i = 1; i < restarts; i++) {
    if (Date.now() - start >= timeLimitMs) break;
    const cand = generateRosterFromSeed(data, month, seed, i, { autoCover: opts.autoCover, history: opts.history });
    const candScore = scoreRoster(data, cand, vOpts);
    runsCompleted++;
    if (compareRosterScores(candScore, bestScore) < 0) {
      best = cand;
      bestScore = candScore;
      restartUsed = i;
    }
  }
  best.meta = { seed, restartUsed, runsCompleted };
  baseline.meta = { seed, restartUsed: 0, runsCompleted };
  return {
    roster: best,
    baseline,
    bestScore,
    baselineScore,
    seed,
    runsCompleted,
    restartUsed,
    improved: compareRosterScores(bestScore, baselineScore) < 0
  };
}
function applySingleChange(data, r, ch) {
  const data2 = { ...data, leaves: [...data.leaves] };
  const r2 = structuredClone(r);
  let droppedCovers = [];
  if (ch.type === "LEAVE") {
    const lv = ch.leave;
    if (!data2.leaves.some((x) => x.employeeId === lv.employeeId && x.date === lv.date && x.type === lv.type)) {
      data2.leaves.push(lv);
    }
    if (r2.entries[lv.employeeId]?.[lv.date] !== "HOLIDAY") {
      r2.entries[lv.employeeId][lv.date] = lv.type === "COMP_OFF" ? "COMP_OFF" : "LEAVE";
    }
    droppedCovers = r2.covers.filter((cv) => cv.employeeId === lv.employeeId && cv.date === lv.date);
    r2.covers = r2.covers.filter((cv) => !(cv.employeeId === lv.employeeId && cv.date === lv.date));
  } else if (ch.type === "MANUAL_EDIT") {
    const kind = ch.editKind ?? "SET_STATUS";
    if (kind === "SET_STATUS" && ch.date && ch.status) {
      r2.entries[ch.employeeId][ch.date] = ch.status;
      if (ch.status !== "WORK") {
        droppedCovers = r2.covers.filter((cv) => cv.employeeId === ch.employeeId && cv.date === ch.date);
        r2.covers = r2.covers.filter((cv) => !(cv.employeeId === ch.employeeId && cv.date === ch.date));
      }
    } else if (kind === "ADD_COVER" && ch.cover) {
      const cv = ch.cover;
      if (!r2.covers.some((x) => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date)) {
        r2.covers.push(cv);
      }
    } else if (kind === "REMOVE_COVER" && ch.cover) {
      const cv = ch.cover;
      droppedCovers = r2.covers.filter((x) => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date);
      r2.covers = r2.covers.filter((x) => !(x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date));
    } else if (kind === "SWAP_OFF" && ch.swap) {
      r2.entries[ch.employeeId][ch.swap.from] = "WORK";
      r2.entries[ch.employeeId][ch.swap.to] = "WEEKLY_OFF";
      droppedCovers = r2.covers.filter((cv) => cv.employeeId === ch.employeeId && cv.date === ch.swap.to);
      r2.covers = r2.covers.filter((cv) => !(cv.employeeId === ch.employeeId && cv.date === ch.swap.to));
    }
  } else if (ch.type === "SUGGESTION") {
    for (const m of ch.suggestion.apply?.moves ?? []) {
      r2.entries[m.employeeId][m.from] = "WORK";
      r2.entries[m.employeeId][m.to] = "WEEKLY_OFF";
      const movedDrops = r2.covers.filter((cv) => cv.employeeId === m.employeeId && cv.date === m.to);
      droppedCovers.push(...movedDrops);
      r2.covers = r2.covers.filter((cv) => !(cv.employeeId === m.employeeId && cv.date === m.to));
    }
    for (const cv of ch.suggestion.apply?.covers ?? []) {
      if (!r2.covers.some((x) => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date)) {
        r2.covers.push(cv);
      }
    }
  }
  return { data: data2, roster: r2, droppedCovers };
}
function replayRoster(data, managed, opts = {}) {
  let curData = { ...data, leaves: [...data.leaves] };
  let curRoster = structuredClone(managed.base);
  for (const ch of managed.changes) {
    const res = applySingleChange(curData, curRoster, ch);
    curData = res.data;
    curRoster = res.roster;
  }
  const issues = validate(curData, curRoster, opts);
  return { data: curData, roster: curRoster, issues };
}
function addRosterChange(data, managed, change, opts = {}) {
  const before = replayRoster(data, managed, opts);
  const step = applySingleChange(before.data, before.roster, change);
  const storedChange = { ...structuredClone(change), droppedCovers: step.droppedCovers };
  const nextManaged = { base: managed.base, changes: [...managed.changes, storedChange] };
  const afterIssues = validate(step.data, step.roster, opts);
  return {
    managed: nextManaged,
    data: step.data,
    roster: step.roster,
    droppedCovers: step.droppedCovers,
    issues: afterIssues,
    newIssues: afterIssues.filter((i) => !before.issues.some((b) => b.id === i.id))
  };
}
function removeRosterChange(data, managed, changeId, opts = {}) {
  const removed = managed.changes.find((c2) => c2.id === changeId);
  const nextManaged = {
    base: managed.base,
    changes: managed.changes.filter((c2) => c2.id !== changeId)
  };
  const replayed = replayRoster(data, nextManaged, opts);
  const c = new Ctx(replayed.data);
  const restoredCovers = [];
  const unrestoredCovers = [];
  for (const cv of removed?.droppedCovers ?? []) {
    const present = replayed.roster.covers.some((x) => x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date);
    const workingOnDay = replayed.roster.entries[cv.employeeId]?.[cv.date] === "WORK";
    const proc = c.procById.get(cv.processId);
    const neededOnDay = proc ? c.required(proc, cv.date) > 0 : false;
    if (present && workingOnDay && neededOnDay) {
      restoredCovers.push(cv);
    } else {
      const reason = !present ? "no longer present after remaining changes" : !workingOnDay ? `${c.name(cv.employeeId)} is not WORK on ${cv.date}` : "process does not require coverage on that day";
      if (present) {
        replayed.roster.covers = replayed.roster.covers.filter((x) => !(x.employeeId === cv.employeeId && x.processId === cv.processId && x.date === cv.date));
      }
      unrestoredCovers.push({ cover: cv, reason });
    }
  }
  return {
    managed: nextManaged,
    data: replayed.data,
    roster: replayed.roster,
    issues: validate(replayed.data, replayed.roster, opts),
    restoredCovers,
    unrestoredCovers
  };
}

// src/db.ts
function parseWeekdayMap(raw) {
  if (!raw || typeof raw !== "object") return void 0;
  const entries = Object.entries(raw);
  if (!entries.length) return void 0;
  const out = {};
  for (const [k, v] of entries) out[Number(k)] = Number(v);
  return out;
}
function prevMonthStr(month) {
  const [y, m] = month.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 2, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}
async function loadDataset(client) {
  const [podsRes, empRes, brandRes, procRes, assignRes, holRes, leaveRes, setRes] = await Promise.all([
    client.from("pods").select("id,name,lead_id,active").order("id"),
    client.from("employees").select("id,name,pod_id,is_lead,preferred_off,fixed_weekly_off,active").order("id"),
    client.from("brands").select("id,name,active").order("id"),
    client.from("processes").select("id,brand_id,name,calendar,min_staff,min_staff_by_weekday,active").order("id"),
    client.from("assignments").select("employee_id,process_id").order("employee_id").order("process_id"),
    client.from("holidays").select("date,name").order("date"),
    client.from("leaves").select("employee_id,date,type").order("date").order("employee_id"),
    client.from("settings").select("key,value")
  ]);
  for (const res of [podsRes, empRes, brandRes, procRes, assignRes, holRes, leaveRes, setRes]) {
    if (res.error) throw new Error(`loadDataset failed: ${res.error.message}`);
  }
  const settingsMap = new Map((setRes.data ?? []).map((r) => [r.key, r.value]));
  const settings = {
    weeklyOffs: Number(settingsMap.get("weeklyOffs") ?? 1),
    maxConsecutive: Number(settingsMap.get("maxConsecutive") ?? 6),
    leadsCountForCoverage: Boolean(settingsMap.get("leadsCountForCoverage") ?? false),
    maxCoversPerDay: Number(settingsMap.get("maxCoversPerDay") ?? 1),
    maxCoversPerWeek: Number(settingsMap.get("maxCoversPerWeek") ?? 2),
    coverScope: settingsMap.get("coverScope") ?? "POD",
    minDaysForQuota: Number(settingsMap.get("minDaysForQuota") ?? 5),
    soleOwnerWarnAt: Number(settingsMap.get("soleOwnerWarnAt") ?? 4),
    compOffPolicy: settingsMap.get("compOffPolicy") ?? "MANUAL",
    compOffEarnOnHoliday: Boolean(settingsMap.get("compOffEarnOnHoliday") ?? true),
    compOffExpiryDays: Number(settingsMap.get("compOffExpiryDays") ?? 30)
  };
  const processes2 = (procRes.data ?? []).map((p) => {
    const byWd = parseWeekdayMap(p.min_staff_by_weekday);
    return {
      id: p.id,
      brandId: p.brand_id,
      name: p.name,
      calendar: p.calendar,
      minStaff: Number(p.min_staff),
      ...byWd ? { minStaffByWeekday: byWd } : {},
      ...p.active === false ? { active: false } : {}
    };
  });
  return {
    pods: (podsRes.data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      leadId: p.lead_id ?? "",
      ...p.active === false ? { active: false } : {}
    })),
    employees: (empRes.data ?? []).map((e) => ({
      id: e.id,
      name: e.name,
      podId: e.pod_id,
      isLead: Boolean(e.is_lead),
      preferredOff: e.preferred_off === null || e.preferred_off === void 0 ? void 0 : Number(e.preferred_off),
      ...e.fixed_weekly_off !== null && e.fixed_weekly_off !== void 0 ? { fixedWeeklyOff: Number(e.fixed_weekly_off) } : {},
      ...e.active === false ? { active: false } : {}
    })),
    brands: (brandRes.data ?? []).map((b) => ({
      id: b.id,
      name: b.name,
      ...b.active === false ? { active: false } : {}
    })),
    processes: processes2,
    assignments: (assignRes.data ?? []).map((a) => ({
      employeeId: a.employee_id,
      processId: a.process_id
    })),
    holidays: (holRes.data ?? []).map((h) => ({ date: h.date, name: h.name })),
    leaves: (leaveRes.data ?? []).map((l) => ({
      employeeId: l.employee_id,
      date: l.date,
      type: l.type
    })),
    settings
  };
}
async function loadCompOffCredits(client) {
  const { data, error } = await client.from("comp_off_credits").select("id,employee_id,earned_date,expiry_date,used_date,reason").order("earned_date");
  if (error) throw new Error(`loadCompOffCredits failed: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    employeeId: r.employee_id,
    earnedDate: r.earned_date,
    expiryDate: r.expiry_date,
    usedDate: r.used_date ?? void 0,
    reason: r.reason ?? void 0
  }));
}
async function loadRoster(client, rosterId, version) {
  const [rRes, cRes, chRes, vRes] = await Promise.all([
    client.from("rosters").select("id,month,status,seed,settings,notes,prev_roster_id,created_at").eq("id", rosterId).maybeSingle(),
    client.from("roster_covers").select("employee_id,process_id,date").eq("roster_id", rosterId),
    client.from("roster_changes").select("id,seq,type,payload,reason,created_at").eq("roster_id", rosterId).eq("active", true).order("seq"),
    version !== void 0 ? client.from("roster_versions").select("version,snapshot").eq("roster_id", rosterId).eq("version", version).maybeSingle() : client.from("roster_versions").select("version,snapshot").eq("roster_id", rosterId).order("version", { ascending: false }).limit(1).maybeSingle()
  ]);
  if (rRes.error) throw new Error(`loadRoster failed: ${rRes.error.message}`);
  if (!rRes.data) return null;
  for (const res of [cRes, chRes, vRes]) if (res.error) throw new Error(`loadRoster child failed: ${res.error.message}`);
  if (version !== void 0 && !vRes.data) return null;
  const entries = {};
  for (let from = 0; ; from += 1e3) {
    const eRes = await client.from("roster_entries").select("employee_id,date,status").eq("roster_id", rosterId).order("employee_id").order("date").range(from, from + 999);
    if (eRes.error) throw new Error(`loadRoster entries failed: ${eRes.error.message}`);
    const rows = eRes.data ?? [];
    for (const row of rows) {
      const eid = row.employee_id;
      if (!entries[eid]) entries[eid] = {};
      entries[eid][row.date] = row.status;
    }
    if (rows.length < 1e3) break;
  }
  const covers = (cRes.data ?? []).map((cv) => ({
    employeeId: cv.employee_id,
    processId: cv.process_id,
    date: cv.date
  }));
  const base = {
    month: rRes.data.month,
    entries,
    covers,
    notes: Array.isArray(rRes.data.notes) ? rRes.data.notes : [],
    ...rRes.data.seed !== null ? { meta: { seed: Number(rRes.data.seed) } } : {}
  };
  const changes = (chRes.data ?? []).map((ch) => {
    const payload = ch.payload;
    const rawType = ch.type;
    const type = rawType === "APPLIED_SUGGESTION" ? "SUGGESTION" : rawType;
    return { ...payload, id: ch.id, type, reason: ch.reason ?? void 0, createdAt: ch.created_at };
  });
  const activeVersion = vRes.data ? Number(vRes.data.version) : 1;
  return {
    record: {
      id: rRes.data.id,
      month: rRes.data.month,
      status: rRes.data.status,
      seed: rRes.data.seed === null ? null : Number(rRes.data.seed),
      settings: rRes.data.settings,
      notes: base.notes,
      prevRosterId: rRes.data.prev_roster_id ?? null,
      createdAt: rRes.data.created_at,
      latestVersion: activeVersion
    },
    managed: { base, changes },
    versionSnapshot: vRes.data?.snapshot,
    activeVersion
  };
}
async function loadCarryInHistoryFromDb(client, data, month) {
  const prevMonth = prevMonthStr(month);
  const { data: prevRow, error } = await client.from("rosters").select("id").eq("month", prevMonth).eq("status", "PUBLISHED").maybeSingle();
  if (error) throw new Error(`loadCarryInHistoryFromDb failed: ${error.message}`);
  if (!prevRow) return {};
  const loaded = await loadRoster(client, prevRow.id);
  if (!loaded) return {};
  const replayed = replayRoster(data, loaded.managed);
  return {
    history: extractCarryInHistory(replayed.roster, 6),
    prevRosterId: prevRow.id
  };
}
async function saveRosterViaRpc(client, params) {
  const {
    data,
    base,
    changes = [],
    status = "DRAFT",
    seed = base.meta?.seed ?? null,
    prevRosterId = null,
    reason = "Initial generation",
    actor = "manager",
    history,
    creditLedger,
    requestId
  } = params;
  const managed = { base, changes };
  const replayed = replayRoster(data, managed, { history, creditLedger });
  const errors = replayed.issues.filter((i) => i.severity === "ERROR").length;
  const warnings = replayed.issues.filter((i) => i.severity === "WARNING").length;
  const rec = reconcileCompOffCredits(data, replayed.roster, creditLedger ?? []);
  const entries = [];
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
    covers: base.covers.map((cv) => ({ employee_id: cv.employeeId, process_id: cv.processId, date: cv.date })),
    snapshot: replayed.roster,
    error_count: errors,
    warning_count: warnings,
    reason,
    request_id: requestId ?? null,
    actor,
    credits_earned: rec.earnedThisMonth.map((cr) => ({
      id: cr.id,
      employee_id: cr.employeeId,
      earned_date: cr.earnedDate,
      expiry_date: cr.expiryDate,
      used_date: rec.updatedLedger.find((u) => u.employeeId === cr.employeeId && u.earnedDate === cr.earnedDate)?.usedDate ?? null,
      reason: cr.reason ?? null
    })),
    credits_used: rec.usedCredits.filter((u) => u.credit && !u.credit.earnedDate.startsWith(base.month)).map((u) => ({ employee_id: u.credit.employeeId, earned_date: u.credit.earnedDate, used_date: u.date }))
  };
  const { data: res, error } = await client.rpc("rpc_generate_roster", { payload });
  if (error) throw new Error(error.message);
  return { rosterId: res.roster_id, version: Number(res.version) };
}
async function applyChangeViaRpc(client, p) {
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
    credits_cleared: p.creditsCleared ?? []
  };
  const { data: res, error } = await client.rpc("rpc_apply_change", { payload });
  if (error) throw new Error(error.message);
  return {
    rosterId: res.roster_id,
    version: Number(res.version),
    changeId: res.change_id ?? null,
    idempotent: Boolean(res.idempotent),
    snapshot: res.snapshot,
    errorCount: res.error_count !== void 0 ? Number(res.error_count) : void 0,
    warningCount: res.warning_count !== void 0 ? Number(res.warning_count) : void 0
  };
}

// src/api-handlers.ts
function ok(requestId, startMs, data) {
  return {
    status: 200,
    body: { ok: true, requestId, durationMs: Date.now() - startMs, data }
  };
}
function fail(requestId, startMs, code, message, details) {
  return {
    status: ERROR_STATUS[code],
    body: {
      ok: false,
      requestId,
      durationMs: Date.now() - startMs,
      error: { code, message, ...details !== void 0 ? { details } : {} }
    }
  };
}
function countIssues(issues) {
  return {
    errors: issues.filter((i) => i.severity === "ERROR").length,
    warnings: issues.filter((i) => i.severity === "WARNING").length,
    info: issues.filter((i) => i.severity === "INFO").length,
    gaps: issues.filter((i) => i.code === "COVERAGE_GAP").length
  };
}
function groupIssues(issues) {
  return {
    ERROR: issues.filter((i) => i.severity === "ERROR"),
    WARNING: issues.filter((i) => i.severity === "WARNING"),
    INFO: issues.filter((i) => i.severity === "INFO")
  };
}
function mapRpcError(msg) {
  if (msg.includes("PUBLISHED_LOCKED")) {
    return { code: "PUBLISHED_LOCKED", message: "A published roster already exists for this month." };
  }
  if (msg.includes("NOT_FOUND")) {
    return { code: "NOT_FOUND", message: "Roster not found." };
  }
  if (msg.includes("ARCHIVED")) {
    return { code: "PUBLISHED_LOCKED", message: "Archived rosters cannot be modified." };
  }
  if (msg.includes("PUBLISH_BLOCKED")) {
    return { code: "INFEASIBLE_REQUEST", message: "Cannot publish roster while validation errors remain." };
  }
  const vcMatch = msg.match(/VERSION_CONFLICT:(\d+)/);
  if (vcMatch) {
    const latestVersion = Number(vcMatch[1]);
    return {
      code: "VERSION_CONFLICT",
      message: `Roster version conflict: latest version is v${latestVersion}.`,
      details: { latestVersion }
    };
  }
  return { code: "INTERNAL", message: msg };
}
function computeRipple(data, beforeRoster, afterRoster) {
  const c = new Ctx(data);
  const dates = monthDates(afterRoster.month);
  const ripple = [];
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
          required: c.required(p, d)
        });
      }
    }
  }
  return ripple;
}
async function handleGenerate(client, req, requestId = crypto.randomUUID()) {
  const startMs = Date.now();
  if (!req || typeof req.month !== "string" || !/^\d{4}-\d{2}$/.test(req.month)) {
    return fail(requestId, startMs, "BAD_INPUT", "month must be in YYYY-MM format.");
  }
  const seed = req.seed ?? Math.floor(Math.random() * 1e5);
  const restarts = Math.min(50, Math.max(1, req.restarts ?? 30));
  const timeBudgetMs = Math.min(1e4, Math.max(200, req.timeBudgetMs ?? 1500));
  const autoCover = req.autoCover ?? true;
  try {
    const { data: existingPub, error: pubErr } = await client.from("rosters").select("id").eq("month", req.month).eq("status", "PUBLISHED").maybeSingle();
    if (pubErr) return fail(requestId, startMs, "INTERNAL", pubErr.message);
    if (existingPub) {
      return fail(requestId, startMs, "PUBLISHED_LOCKED", `A PUBLISHED roster already exists for ${req.month}. Use apply-change to update it.`);
    }
    const data = await loadDataset(client);
    if (!data.employees.length || !data.processes.length) {
      return fail(requestId, startMs, "INFEASIBLE_REQUEST", "At least one employee and one process are required to generate a roster.");
    }
    const [{ history, prevRosterId }, creditLedger] = await Promise.all([
      loadCarryInHistoryFromDb(client, data, req.month),
      loadCompOffCredits(client)
    ]);
    const best = generateBestRoster(data, req.month, {
      seed,
      restarts,
      timeLimitMs: timeBudgetMs,
      autoCover,
      history,
      creditLedger
    });
    const issues = validate(data, best.roster, { history, creditLedger, includeSuggestions: true });
    const fairness = computeFairnessStats(data, best.roster, { history, creditLedger });
    const counts = countIssues(issues);
    const saved = await saveRosterViaRpc(client, {
      data,
      base: best.roster,
      status: "DRAFT",
      seed,
      prevRosterId: prevRosterId ?? null,
      reason: `Generated draft (${best.runsCompleted} restart(s), seed ${seed})`,
      actor: req.actor ?? "manager",
      history,
      creditLedger,
      requestId
    });
    return ok(requestId, startMs, {
      rosterId: saved.rosterId,
      version: saved.version,
      month: req.month,
      status: "DRAFT",
      partial: best.runsCompleted < restarts,
      runsCompleted: best.runsCompleted,
      seed,
      counts: { ...counts, coversUsed: best.roster.covers.length },
      issuesBySeverity: groupIssues(issues),
      baselineScore: best.baselineScore,
      bestScore: best.bestScore,
      fairness,
      notes: best.roster.notes
    });
  } catch (err) {
    const mapped = mapRpcError(err instanceof Error ? err.message : String(err));
    return fail(requestId, startMs, mapped.code, mapped.message, mapped.details);
  }
}
async function handleValidate(client, req, requestId = crypto.randomUUID()) {
  const startMs = Date.now();
  if (!req || typeof req.rosterId !== "string" || !req.rosterId.trim()) {
    return fail(requestId, startMs, "BAD_INPUT", "rosterId is required.");
  }
  try {
    const [data, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, req.rosterId, req.version),
      loadCompOffCredits(client)
    ]);
    if (!loaded) {
      return fail(requestId, startMs, "NOT_FOUND", `Roster ${req.rosterId}${req.version ? ` v${req.version}` : ""} not found.`);
    }
    const { history } = await loadCarryInHistoryFromDb(client, data, loaded.record.month);
    const includeSuggestions = req.includeSuggestions ?? true;
    const vOpts = { history, creditLedger, includeSuggestions };
    const baseReplayed = replayRoster(data, loaded.managed, vOpts);
    const baseIssues = req.version !== void 0 && loaded.versionSnapshot ? validate(data, loaded.versionSnapshot, vOpts) : baseReplayed.issues;
    if (!req.proposedEdits?.length) {
      const counts2 = countIssues(baseIssues);
      return ok(requestId, startMs, {
        rosterId: loaded.record.id,
        version: loaded.activeVersion,
        publishable: counts2.errors === 0,
        counts: counts2,
        issues: baseIssues
      });
    }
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
      ...req.compareToCurrent ? {
        diff: {
          newIssues: afterReplayed.issues.filter((i) => !baseIssues.some((b) => b.id === i.id)),
          resolvedIssues: baseIssues.filter((b) => !afterReplayed.issues.some((a) => a.id === b.id))
        }
      } : {}
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fail(requestId, startMs, "INTERNAL", msg);
  }
}
async function handleApplyChange(client, req, requestId = req?.requestId || crypto.randomUUID()) {
  const startMs = Date.now();
  if (!req || !req.rosterId || !Number.isInteger(req.baseVersion) || req.baseVersion < 1 || !req.requestId || !req.action) {
    return fail(requestId, startMs, "BAD_INPUT", "rosterId, baseVersion (>=1), requestId, and action are required.");
  }
  try {
    const [data, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, req.rosterId),
      loadCompOffCredits(client)
    ]);
    if (!loaded) return fail(requestId, startMs, "NOT_FOUND", `Roster ${req.rosterId} not found.`);
    if (loaded.record.status === "ARCHIVED") {
      return fail(requestId, startMs, "PUBLISHED_LOCKED", "Archived roster cannot be modified.");
    }
    const { data: existingVer } = await client.from("roster_versions").select("version,snapshot").eq("roster_id", req.rosterId).eq("request_id", req.requestId).maybeSingle();
    const { history } = await loadCarryInHistoryFromDb(client, data, loaded.record.month);
    const vOpts = { history, creditLedger, includeSuggestions: true };
    if (existingVer) {
      const snap = existingVer.snapshot;
      const iss = validate(data, snap, vOpts);
      const counts = countIssues(iss);
      return ok(requestId, startMs, {
        rosterId: req.rosterId,
        version: Number(existingVer.version),
        changeId: null,
        idempotent: true,
        publishable: counts.errors === 0,
        status: loaded.record.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT",
        counts,
        newIssues: [],
        resolvedIssues: [],
        remainingIssues: iss,
        ripple: [],
        droppedCovers: [],
        restoredCovers: [],
        unrestoredCovers: []
      });
    }
    if (loaded.record.status === "PUBLISHED" && !req.reason?.trim()) {
      return fail(requestId, startMs, "BAD_INPUT", "A reason is required when modifying a published roster.");
    }
    if (req.baseVersion !== loaded.activeVersion) {
      return fail(
        requestId,
        startMs,
        "VERSION_CONFLICT",
        `Stale baseVersion v${req.baseVersion}; latest version is v${loaded.activeVersion}.`,
        { latestVersion: loaded.activeVersion }
      );
    }
    const before = replayRoster(data, loaded.managed, vOpts);
    const monthSet = new Set(monthDates(loaded.record.month));
    const empExists = (id) => data.employees.some((e) => e.id === id);
    let afterData = before.data;
    let afterRoster = before.roster;
    let afterIssues = before.issues;
    let droppedCovers = [];
    let restoredCovers = [];
    let unrestoredCovers = [];
    let rpcMode = "ADD";
    let targetChangeId;
    let changeType;
    let changePayload;
    let leaveUpsert = null;
    let leaveDelete = null;
    let auditAction = "APPLY_CHANGE";
    if (req.action.kind === "ADD_LEAVE") {
      const empId = req.action.employeeId;
      const datesToApply = req.action.dates?.length ? req.action.dates : req.action.date ? [req.action.date] : [];
      if (!empExists(empId)) {
        return fail(requestId, startMs, "BAD_INPUT", `Unknown employee ${empId}.`);
      }
      if (!datesToApply.length || datesToApply.some((d2) => !monthSet.has(d2))) {
        return fail(requestId, startMs, "BAD_INPUT", `All leave dates must fall within ${loaded.record.month}.`);
      }
      if (datesToApply.some((d2) => before.data.leaves.some((l) => l.employeeId === empId && l.date === d2))) {
        return fail(requestId, startMs, "BAD_INPUT", `Employee already has leave recorded on one of the requested dates.`);
      }
      if (datesToApply.length > 1) {
        return fail(requestId, startMs, "BAD_INPUT", "Submit one date per ADD_LEAVE request so each leave links 1:1 to a change record.");
      }
      const d = datesToApply[0];
      const ch = {
        id: req.requestId,
        type: "LEAVE",
        leave: { employeeId: req.action.employeeId, date: d, type: req.action.leaveType },
        reason: req.reason
      };
      const step = addRosterChange(data, loaded.managed, ch, vOpts);
      afterData = step.data;
      afterRoster = step.roster;
      afterIssues = step.issues;
      droppedCovers = step.droppedCovers;
      rpcMode = "ADD";
      changeType = "LEAVE";
      changePayload = { ...ch, droppedCovers };
      leaveUpsert = { employee_id: req.action.employeeId, date: d, type: req.action.leaveType };
      auditAction = "ADD_LEAVE";
    } else if (req.action.kind === "REMOVE_LEAVE") {
      const act = req.action;
      const target = act.changeId ? loaded.managed.changes.find((c) => c.id === act.changeId && c.type === "LEAVE") : loaded.managed.changes.find(
        (c) => c.type === "LEAVE" && c.leave.employeeId === act.employeeId && c.leave.date === act.date
      );
      if (!target || target.type !== "LEAVE") {
        return fail(requestId, startMs, "NOT_FOUND", "Active leave change not found on this roster.");
      }
      const dataWithoutLeave = {
        ...data,
        leaves: data.leaves.filter((l) => !(l.employeeId === target.leave.employeeId && l.date === target.leave.date))
      };
      const rem = removeRosterChange(dataWithoutLeave, loaded.managed, target.id, vOpts);
      afterData = rem.data;
      afterRoster = rem.roster;
      afterIssues = rem.issues;
      restoredCovers = rem.restoredCovers;
      unrestoredCovers = rem.unrestoredCovers;
      rpcMode = "DEACTIVATE";
      targetChangeId = target.id;
      leaveDelete = { employee_id: target.leave.employeeId, date: target.leave.date };
      auditAction = "REMOVE_LEAVE";
    } else if (req.action.kind === "REVERT_CHANGE") {
      const act = req.action;
      const target = loaded.managed.changes.find((c) => c.id === act.changeId);
      if (!target) {
        return fail(requestId, startMs, "NOT_FOUND", "Active change not found on this roster.");
      }
      const dataForRevert = target.type === "LEAVE" ? {
        ...data,
        leaves: data.leaves.filter((l) => !(l.employeeId === target.leave.employeeId && l.date === target.leave.date))
      } : data;
      const rem = removeRosterChange(dataForRevert, loaded.managed, target.id, vOpts);
      afterData = rem.data;
      afterRoster = rem.roster;
      afterIssues = rem.issues;
      restoredCovers = rem.restoredCovers;
      unrestoredCovers = rem.unrestoredCovers;
      rpcMode = "DEACTIVATE";
      targetChangeId = target.id;
      if (target.type === "LEAVE") {
        leaveDelete = { employee_id: target.leave.employeeId, date: target.leave.date };
      }
      auditAction = `REVERT:${target.type}`;
    } else if (req.action.kind === "MANUAL_EDIT") {
      const a = req.action;
      if (!empExists(a.employeeId)) {
        return fail(requestId, startMs, "BAD_INPUT", `Unknown employee ${a.employeeId}.`);
      }
      const kind = a.editKind ?? "SET_STATUS";
      if (kind === "SET_STATUS" && (!a.date || !monthSet.has(a.date) || !a.status)) {
        return fail(requestId, startMs, "BAD_INPUT", "SET_STATUS requires a valid date in the month and status.");
      }
      if ((kind === "ADD_COVER" || kind === "REMOVE_COVER") && (!a.cover || !monthSet.has(a.cover.date))) {
        return fail(requestId, startMs, "BAD_INPUT", `${kind} requires a cover with date in ${loaded.record.month}.`);
      }
      if (kind === "SWAP_OFF" && (!a.swap || !monthSet.has(a.swap.from) || !monthSet.has(a.swap.to))) {
        return fail(requestId, startMs, "BAD_INPUT", "SWAP_OFF requires valid from/to dates in the month.");
      }
      const ch = {
        id: req.requestId,
        type: "MANUAL_EDIT",
        editKind: kind,
        employeeId: a.employeeId,
        date: a.date,
        status: a.status,
        cover: a.cover,
        swap: a.swap,
        reason: req.reason
      };
      const step = addRosterChange(data, loaded.managed, ch, vOpts);
      afterData = step.data;
      afterRoster = step.roster;
      afterIssues = step.issues;
      droppedCovers = step.droppedCovers;
      rpcMode = "ADD";
      changeType = "MANUAL_EDIT";
      changePayload = { ...ch, droppedCovers };
      auditAction = `MANUAL_EDIT:${kind}`;
    } else if (req.action.kind === "APPLY_SUGGESTION") {
      const targetId = req.action.suggestionId;
      const sg = before.issues.flatMap((i) => i.suggestions ?? []).find((s) => s.id === targetId);
      if (!sg) {
        return fail(
          requestId,
          startMs,
          "VERSION_CONFLICT",
          `Suggestion "${targetId}" is no longer available on version v${loaded.activeVersion}.`,
          { latestVersion: loaded.activeVersion }
        );
      }
      const ch = {
        id: req.requestId,
        type: "SUGGESTION",
        suggestion: sg,
        reason: req.reason
      };
      const step = addRosterChange(data, loaded.managed, ch, vOpts);
      afterData = step.data;
      afterRoster = step.roster;
      afterIssues = step.issues;
      droppedCovers = step.droppedCovers;
      rpcMode = "ADD";
      changeType = "APPLIED_SUGGESTION";
      changePayload = { ...ch, droppedCovers };
      auditAction = "APPLY_SUGGESTION";
    } else if (req.action.kind === "PUBLISH") {
      if (loaded.record.status === "DRAFT") {
        const { data: staleRow } = await client.from("rosters").select("stale_since").eq("id", req.rosterId).maybeSingle();
        if (staleRow?.stale_since) {
          return fail(requestId, startMs, "INFEASIBLE_REQUEST", "Roster is stale because master data changed. Regenerate or re-validate before publishing.");
        }
      }
      const errCount = before.issues.filter((i) => i.severity === "ERROR").length;
      if (errCount > 0) {
        return fail(requestId, startMs, "INFEASIBLE_REQUEST", `Cannot publish roster with ${errCount} error(s).`);
      }
      rpcMode = "PUBLISH";
      auditAction = "PUBLISH";
    }
    const beforeCounts = countIssues(before.issues);
    const afterCounts = countIssues(afterIssues);
    const rec = reconcileCompOffCredits(afterData, afterRoster, creditLedger);
    const cleared = [];
    if (req.action.kind === "REMOVE_LEAVE" && leaveDelete) {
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
      actor: req.actor ?? "manager",
      auditAction,
      beforeSummary: beforeCounts,
      afterSummary: afterCounts,
      leaveUpsert,
      leaveDelete,
      creditsEarned: rec.earnedThisMonth.map((cr) => ({
        id: cr.id,
        employee_id: cr.employeeId,
        earned_date: cr.earnedDate,
        expiry_date: cr.expiryDate,
        used_date: rec.updatedLedger.find((u) => u.employeeId === cr.employeeId && u.earnedDate === cr.earnedDate)?.usedDate ?? null,
        reason: cr.reason ?? null
      })),
      creditsUsed: rec.usedCredits.filter((u) => u.credit && !u.credit.earnedDate.startsWith(loaded.record.month)).map((u) => ({ employee_id: u.credit.employeeId, earned_date: u.credit.earnedDate, used_date: u.date })),
      creditsCleared: cleared
    });
    const newStatus = req.action.kind === "PUBLISH" || loaded.record.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT";
    return ok(requestId, startMs, {
      rosterId: req.rosterId,
      version: rpcRes.version,
      changeId: rpcRes.changeId,
      idempotent: rpcRes.idempotent,
      publishable: afterCounts.errors === 0,
      status: newStatus,
      counts: afterCounts,
      newIssues: afterIssues.filter((i) => !before.issues.some((b) => b.id === i.id)),
      resolvedIssues: before.issues.filter((b) => !afterIssues.some((a) => a.id === b.id)),
      remainingIssues: afterIssues,
      ripple: computeRipple(afterData, before.roster, afterRoster),
      droppedCovers,
      restoredCovers,
      unrestoredCovers
    });
  } catch (err) {
    const mapped = mapRpcError(err instanceof Error ? err.message : String(err));
    return fail(requestId, startMs, mapped.code, mapped.message, mapped.details);
  }
}
async function handleWhatIf(client, req, requestId = crypto.randomUUID()) {
  const startMs = Date.now();
  if (!req || !req.rosterId) {
    return fail(requestId, startMs, "BAD_INPUT", "rosterId is required.");
  }
  try {
    const [data, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, req.rosterId, req.version),
      loadCompOffCredits(client)
    ]);
    if (!loaded) return fail(requestId, startMs, "NOT_FOUND", `Roster ${req.rosterId} not found.`);
    const { history } = await loadCarryInHistoryFromDb(client, data, loaded.record.month);
    const vOpts = { history, creditLedger, includeSuggestions: true };
    const before = replayRoster(data, loaded.managed, vOpts);
    const simData = structuredClone(data);
    for (const bu of req.brandUpdates ?? []) {
      const p = simData.processes.find((x) => x.id === bu.processId);
      if (!p) return fail(requestId, startMs, "BAD_INPUT", `Unknown process ${bu.processId}.`);
      if (bu.calendar) p.calendar = bu.calendar;
      if (bu.minStaff !== void 0) p.minStaff = bu.minStaff;
      if (bu.minStaffByWeekday) p.minStaffByWeekday = { ...p.minStaffByWeekday ?? {}, ...bu.minStaffByWeekday };
    }
    for (const empId of req.employeeUpdates?.removeEmployeeIds ?? []) {
      simData.assignments = simData.assignments.filter((a) => a.employeeId !== empId);
    }
    for (const re of req.employeeUpdates?.reassign ?? []) {
      const rm = new Set(re.removeProcessIds ?? []);
      simData.assignments = simData.assignments.filter((a) => !(a.employeeId === re.employeeId && rm.has(a.processId)));
      for (const pid of re.addProcessIds ?? []) {
        if (!simData.assignments.some((a) => a.employeeId === re.employeeId && a.processId === pid)) {
          simData.assignments.push({ employeeId: re.employeeId, processId: pid });
        }
      }
    }
    let afterRoster;
    let afterData = simData;
    let afterIssues;
    let regenerated = false;
    if (req.regenerate) {
      regenerated = true;
      const regen = generateBestRoster(simData, loaded.record.month, {
        seed: loaded.record.seed ?? 42,
        restarts: 10,
        timeLimitMs: Math.min(2e3, Math.max(300, req.timeBudgetMs ?? 1e3)),
        history,
        creditLedger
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
    const cellChanges = [];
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
    const coverageDiff = [];
    for (const d of dates) {
      for (const p of afterData.processes) {
        const bReq = beforeCtx.required(beforeCtx.procById.get(p.id), d);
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
            afterHave: aHave
          });
        }
      }
    }
    const hasConfigEdits = Boolean(req.brandUpdates?.length || req.employeeUpdates?.removeEmployeeIds?.length || req.employeeUpdates?.reassign?.length || req.regenerate);
    const promotePayload = !hasConfigEdits && req.changes?.length ? req.changes.map((ch) => {
      if (ch.type === "LEAVE") {
        return {
          rosterId: req.rosterId,
          baseVersion: loaded.activeVersion,
          reason: ch.reason ?? "Promoted from What-If scenario",
          action: { kind: "ADD_LEAVE", employeeId: ch.leave.employeeId, date: ch.leave.date, leaveType: ch.leave.type }
        };
      }
      if (ch.type === "MANUAL_EDIT") {
        return {
          rosterId: req.rosterId,
          baseVersion: loaded.activeVersion,
          reason: ch.reason ?? "Promoted from What-If scenario",
          action: {
            kind: "MANUAL_EDIT",
            editKind: ch.editKind,
            employeeId: ch.employeeId,
            date: ch.date,
            status: ch.status,
            cover: ch.cover,
            swap: ch.swap
          }
        };
      }
      if (ch.type === "SUGGESTION") {
        return {
          rosterId: req.rosterId,
          baseVersion: loaded.activeVersion,
          reason: ch.reason ?? "Promoted from What-If scenario",
          action: { kind: "APPLY_SUGGESTION", suggestionId: ch.suggestion.id }
        };
      }
      return null;
    }).filter((x) => x !== null) : void 0;
    return ok(requestId, startMs, {
      rosterId: req.rosterId,
      version: loaded.activeVersion,
      regenerated,
      beforeCounts: countIssues(before.issues),
      afterCounts: countIssues(afterIssues),
      newIssues: afterIssues.filter((i) => !before.issues.some((b) => b.id === i.id)),
      resolvedIssues: before.issues.filter((b) => !afterIssues.some((a) => a.id === b.id)),
      cellChanges,
      coverageDiff,
      fairnessBefore: computeFairnessStats(before.data, before.roster, { history, creditLedger }),
      fairnessAfter: computeFairnessStats(afterData, afterRoster, { history, creditLedger }),
      ...promotePayload ? { promotePayload } : {}
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return fail(requestId, startMs, "INTERNAL", msg);
  }
}

// src/seed.ts
var CAL = { A: "ALL_365", D: "DAILY_EXCEPT_PH", S: "EXCEPT_SUN_PH" };
var names = [
  "Priya Nair",
  "Rahul Mehta",
  "Sneha Kulkarni",
  "Arjun Deshmukh",
  "Kavita Joshi",
  "Aditya Rao",
  "Neha Sharma",
  "Rohan Patil",
  "Pooja Iyer",
  "Vikram Singh",
  "Ananya Das",
  "Siddharth Jain",
  "Meera Pillai",
  "Karan Malhotra",
  "Divya Menon",
  "Harsh Vora",
  "Ishita Bose",
  "Manish Yadav",
  "Riya Kapoor",
  "Sahil Khan",
  "Tanvi Gupta",
  "Yash Thakur",
  "Zoya Ansari",
  "Nikhil Reddy",
  "Shreya Banerjee",
  "Omkar Pawar",
  "Lavanya Krishnan",
  "Dev Choudhary",
  "Trisha Sen",
  "Varun Naik",
  "Alisha Fernandes",
  "Gaurav Bhatt",
  "Mitali Shah"
];
var employees = names.map((n, i) => ({
  id: `e${String(i + 1).padStart(2, "0")}`,
  name: n,
  isLead: i < 5,
  podId: `pod${i < 5 ? i + 1 : (i - 5) % 5 + 1}`,
  preferredOff: i < 5 ? void 0 : [0, 3, void 0, 6][i % 4]
}));
var pods = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map((n, i) => ({ id: `pod${i + 1}`, name: `Pod ${n}`, leadId: `e0${i + 1}` }));
var single = [
  ["b01", "Zenith Apparel", "CS:A"],
  ["b02", "Nutrify", "CS:D,ACC:D"],
  ["b03", "Glowbar", "CS:S,NDR:S"],
  ["b04", "UrbanLoom", "CS:A,NDR:S"],
  ["b05", "PetPal", "CS:S"],
  ["b06", "Kaffe Co", "CS:S,ACC:S"],
  ["b07", "Verdant Home", "CS:S,RET:S"],
  ["b08", "Bloom Botanics", "CS:S"],
  ["b09", "TrailForge", "CS:S,NDR:S"],
  ["b10", "Pixel Gadgets", "CS:A,ACC:D"],
  ["b11", "Sip & Brew", "CS:S"],
  ["b12", "Mamma Mia Foods", "CS:S,NDR:S"],
  ["b13", "Luxe Linen", "CS:S,RET:S"],
  ["b14", "FitFuel", "CS:S"],
  ["b15", "Kidoz Toys", "CS:S"],
  ["b16", "StyleSutra", "CS:D"],
  ["b17", "Aroma Atelier", "CS:S"],
  ["b18", "HealthNest", "CS:S,ACC:S"],
  ["b19", "DesiDelights", "CS:S"],
  ["b20", "CraftCorner", "CS:S"]
];
var multi = [
  ["m1", "Aurora Cosmetics", "CS:A,ACC:D,NDR:S"],
  ["m2", "Bharat Bazaar", "CS:A,RET:S"],
  ["m3", "Cobalt Electronics", "CS:D,ACC:D"],
  ["m4", "Dhaga Threads", "CS:S,NDR:S"],
  ["m5", "Everest Outdoors", "CS:A,ACC:D"]
];
var brands = [...single, ...multi].map(([id, name]) => ({ id, name }));
var processes = [];
for (const [bid, , spec] of [...single, ...multi]) for (const part of spec.split(",")) {
  const [pn, cal] = part.split(":");
  processes.push({ id: `${bid}-${pn.toLowerCase()}`, brandId: bid, name: pn, calendar: CAL[cal], minStaff: 1 });
}
processes.find((p) => p.id === "m2-cs").minStaffByWeekday = { 1: 2, 6: 2 };
var A = [];
var give = (e, ...procIds) => procIds.forEach((p) => A.push({ employeeId: e, processId: p }));
var op = (i) => `e${String(i + 6).padStart(2, "0")}`;
var procsOfBrand = (b) => processes.filter((p) => p.brandId === b).map((p) => p.id);
for (let i = 0; i < 14; i++) give(op(i), ...procsOfBrand(single[i][0]));
give(op(14), ...procsOfBrand("b15"), ...procsOfBrand("b16"));
give(op(15), ...procsOfBrand("b17"), ...procsOfBrand("b18"));
give(op(16), ...procsOfBrand("b19"), ...procsOfBrand("b20"));
give("e23", "m1-cs");
give("e24", "m1-acc");
give("e25", "m1-ndr");
give("e26", "m2-cs");
give("e27", "m2-cs");
give("e28", "m2-ret");
give("e29", "m3-cs");
give("e30", "m3-acc");
give("e31", "m4-cs");
give("e32", "m4-ndr", "m5-cs");
give("e33", "m5-cs", "m5-acc");
var leaves = [
  { employeeId: "e07", date: "2027-01-11", type: "PLANNED" },
  { employeeId: "e07", date: "2027-01-12", type: "PLANNED" },
  { employeeId: "e12", date: "2027-01-20", type: "PLANNED" },
  { employeeId: "e24", date: "2027-01-08", type: "COMP_OFF" },
  { employeeId: "e27", date: "2027-01-18", type: "PLANNED" },
  { employeeId: "e27", date: "2027-01-19", type: "PLANNED" }
];
var dataset = {
  pods,
  employees,
  brands,
  processes,
  assignments: A,
  leaves,
  holidays: [
    // illustrative; editable in the UI
    { date: "2027-01-01", name: "New Year's Day" },
    { date: "2027-01-14", name: "Makar Sankranti" },
    { date: "2027-01-26", name: "Republic Day" }
  ],
  settings: {
    weeklyOffs: 1,
    maxConsecutive: 6,
    leadsCountForCoverage: false,
    maxCoversPerDay: 1,
    maxCoversPerWeek: 2,
    coverScope: "POD",
    minDaysForQuota: 5,
    soleOwnerWarnAt: 4,
    compOffPolicy: "MANUAL",
    compOffEarnOnHoliday: true,
    compOffExpiryDays: 30
  }
};

// src/server-dispatch.ts
function getEnv(key) {
  return process.env[key];
}
function getClients() {
  const url = getEnv("SUPABASE_URL") || getEnv("VITE_SUPABASE_URL");
  const anonKey = getEnv("SUPABASE_ANON_KEY") || getEnv("VITE_SUPABASE_ANON_KEY");
  const serviceKey = getEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_ANON_KEY in server environment.");
  }
  const anon = createClient(url, anonKey, { auth: { persistSession: false } });
  const service = serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null;
  return { anon, service };
}
async function handleResetDemo(requestId) {
  const { service } = getClients();
  if (!service) {
    return {
      status: 500,
      body: { ok: false, requestId, error: { code: "INTERNAL", message: "SUPABASE_SERVICE_ROLE_KEY is required on the server for reset-demo." } }
    };
  }
  await service.from("comp_off_credits").delete().neq("id", "");
  await service.from("rosters").delete().neq("id", "00000000-0000-0000-0000-000000000000");
  await service.from("assignments").delete().neq("employee_id", "");
  await service.from("leaves").delete().neq("employee_id", "");
  await service.from("holidays").delete().neq("name", "");
  await service.from("processes").delete().neq("id", "");
  await service.from("brands").delete().neq("id", "");
  await service.from("settings").delete().neq("key", "");
  await service.from("pods").update({ lead_id: null }).neq("id", "");
  await service.from("employees").delete().neq("id", "");
  await service.from("pods").delete().neq("id", "");
  await service.from("shifts").upsert([{ id: "default", name: "Standard Day Shift", start_time: "09:00", end_time: "18:00" }]);
  await service.from("pods").insert(dataset.pods.map((p) => ({ id: p.id, name: p.name, lead_id: null, active: true })));
  await service.from("employees").insert(
    dataset.employees.map((e) => ({
      id: e.id,
      name: e.name,
      pod_id: e.podId,
      is_lead: e.isLead,
      preferred_off: e.preferredOff ?? null,
      fixed_weekly_off: null,
      active: true
    }))
  );
  for (const p of dataset.pods) {
    await service.from("pods").update({ lead_id: p.leadId }).eq("id", p.id);
  }
  await service.from("brands").insert(dataset.brands.map((b) => ({ id: b.id, name: b.name, active: true })));
  await service.from("processes").insert(
    dataset.processes.map((p) => ({
      id: p.id,
      brand_id: p.brandId,
      name: p.name,
      calendar: p.calendar,
      min_staff: p.minStaff,
      min_staff_by_weekday: p.minStaffByWeekday ?? {},
      shift_id: "default",
      active: true
    }))
  );
  await service.from("assignments").insert(dataset.assignments.map((a) => ({ employee_id: a.employeeId, process_id: a.processId })));
  await service.from("holidays").insert([
    { date: "2026-12-25", name: "Christmas Day" },
    ...dataset.holidays.map((h) => ({ date: h.date, name: h.name }))
  ]);
  await service.from("leaves").insert([
    { employee_id: "e26", date: "2026-12-15", type: "PLANNED" },
    ...dataset.leaves.map((l) => ({ employee_id: l.employeeId, date: l.date, type: l.type }))
  ]);
  await service.from("settings").insert(Object.entries(dataset.settings).map(([key, value]) => ({ key, value })));
  const ds = await loadDataset(service);
  const dec = generateBestRoster(ds, "2026-12", { seed: 42, restarts: 15 });
  const decErrors = validate(ds, dec.roster).filter((i) => i.severity === "ERROR").length;
  const decSaved = await saveRosterViaRpc(service, {
    data: ds,
    base: dec.roster,
    status: decErrors === 0 ? "PUBLISHED" : "DRAFT",
    seed: 42,
    reason: "Demo reset: Dec 2026 baseline",
    actor: "reset-demo"
  });
  const { history } = await loadCarryInHistoryFromDb(service, ds, "2027-01");
  const credits = await loadCompOffCredits(service);
  const jan = generateBestRoster(ds, "2027-01", { seed: 42, restarts: 30, history, creditLedger: credits });
  const janSaved = await saveRosterViaRpc(service, {
    data: ds,
    base: jan.roster,
    status: "DRAFT",
    seed: 42,
    prevRosterId: decSaved.rosterId,
    reason: "Demo reset: Jan 2027 draft",
    actor: "reset-demo",
    history,
    creditLedger: credits
  });
  return { status: 200, body: { ok: true, requestId, data: { decRosterId: decSaved.rosterId, janRosterId: janSaved.rosterId } } };
}
async function handleExplain(body, requestId) {
  if (!body?.rosterId || !body?.issueId) {
    return { status: 400, body: { ok: false, requestId, error: { code: "BAD_INPUT", message: "rosterId and issueId are required." } } };
  }
  const { anon } = getClients();
  const [ds, loaded, ledger] = await Promise.all([
    loadDataset(anon),
    loadRoster(anon, body.rosterId, body.version),
    loadCompOffCredits(anon)
  ]);
  if (!loaded) {
    return { status: 404, body: { ok: false, requestId, error: { code: "NOT_FOUND", message: "Roster not found." } } };
  }
  const { history } = await loadCarryInHistoryFromDb(anon, ds, loaded.record.month);
  const replayed = replayRoster(ds, loaded.managed, { history, creditLedger: ledger, includeSuggestions: true });
  const roster = body.version !== void 0 && loaded.versionSnapshot ? loaded.versionSnapshot : replayed.roster;
  const issues = validate(ds, roster, { history, creditLedger: ledger, includeSuggestions: true });
  const issue = issues.find((i) => i.id === body.issueId);
  if (!issue) {
    return { status: 404, body: { ok: false, requestId, error: { code: "NOT_FOUND", message: "Issue not found." } } };
  }
  const fallback = {
    explanation: issue.message + (issue.suggestions?.[0] ? ` Suggested first step: ${issue.suggestions[0].label}.` : ""),
    aiGenerated: false,
    cachedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const apiKey = getEnv("ANTHROPIC_API_KEY");
  if (!apiKey) return { status: 200, body: { ok: true, requestId, data: fallback } };
  try {
    const c = new Ctx(ds);
    const assignedStaff = issue.processId ? (c.staffOf.get(issue.processId) ?? []).map((eid) => ({
      name: c.name(eid),
      status: issue.date ? roster.entries[eid]?.[issue.date] ?? "WORK" : "UNKNOWN"
    })) : [];
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: getEnv("ANTHROPIC_MODEL") || "claude-3-5-haiku-latest",
        max_tokens: 180,
        system: "Explain the scheduling conflict in at most 3 plain-English sentences using ONLY the supplied facts.",
        messages: [{ role: "user", content: JSON.stringify({ issue, assignedStaff }) }]
      })
    });
    if (!resp.ok) return { status: 200, body: { ok: true, requestId, data: fallback } };
    const llm = await resp.json();
    const text = llm.content?.find((x) => x.type === "text")?.text?.trim();
    return {
      status: 200,
      body: { ok: true, requestId, data: text ? { explanation: text, aiGenerated: true, cachedAt: (/* @__PURE__ */ new Date()).toISOString() } : fallback }
    };
  } catch {
    return { status: 200, body: { ok: true, requestId, data: fallback } };
  }
}
async function dispatchApiRequest(fnName, body, requestId) {
  const { anon, service } = getClients();
  switch (fnName) {
    case "generate":
      if (!service) return { status: 500, body: { ok: false, requestId, error: { code: "INTERNAL", message: "SUPABASE_SERVICE_ROLE_KEY missing on server." } } };
      return handleGenerate(service, body, requestId);
    case "validate":
      return handleValidate(anon, body, requestId);
    case "apply-change":
      if (!service) return { status: 500, body: { ok: false, requestId, error: { code: "INTERNAL", message: "SUPABASE_SERVICE_ROLE_KEY missing on server." } } };
      return handleApplyChange(service, body, requestId);
    case "whatif":
      return handleWhatIf(anon, body, requestId);
    case "reset-demo":
      return handleResetDemo(requestId);
    case "explain":
      return handleExplain(body, requestId);
    default:
      return { status: 404, body: { ok: false, requestId, error: { code: "NOT_FOUND", message: `Unknown API function: ${fnName}` } } };
  }
}
export {
  dispatchApiRequest
};
