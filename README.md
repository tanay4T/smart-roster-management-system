# Smart Roster Management System

A scheduling and constraint-validation web app for operations managers running D2C support across multiple brands, pods, and processes. It separates each client's **operating calendar** (when coverage is required) from each **employee's schedule** (when a specific person works), generates monthly rosters with a deterministic greedy solver + seeded restarts, runs an **independent validator** that blocks invalid rosters from publishing, and handles changes (sudden leaves, manual edits, what-if scenarios) as a versioned **base + change log** without rebuilding the whole month.

- **Live App:** `[Add Vercel URL after deploy]`
- **Demo Video (2 min):** `[Add Loom / unlisted YouTube URL after recording]`
- **Preloaded Sample Data:** `33` employees (`5` pod leads + `28` operators), `5` pods, `25` brands (`20` single-owner, `5` multi-employee), `41` processes, `43` assignments.
  - **December 2026:** Seeded as `PUBLISHED` (`0` errors) so January has real 6-day carry-in history.
  - **January 2027:** Seeded as `DRAFT` with `8` leave-caused coverage gaps ready to inspect, resolve, and publish.

---

## Quick Tour (3 Minutes)

1. **Company & Coverage Grids (`/roster?month=2027-01`)** — See all 33 employees grouped by pod alongside the aligned **Coverage Heatmap** (`Green` staffed, `Amber` met via stand-in cover, `Red` gap, `Grey —` closed).
2. **Conflicts Panel (Right Side)** — Errors are grouped by cause (default), with `Date`, `Brand`, and `Flat` toggles plus a dedicated **Review covers** tab showing per-person cover load. Click any error to jump to and pulse the exact cell.
3. **5 URL-Driven Views** — Switch between `Company`, `Pod`, `Brand` (shows stand-in covers and `"also on"` chips), `Process`, `Employee` (Mon–Sun month calendar), and `Fairness` (grouped by calendar pattern).
4. **Scenario A (Sole Owner Leave)** — Click **Add Leave → Guided Demo: Scenario A**. Zenith Apparel (`365-day`, single owner) flags an immediate gap with ranked cover suggestions.
5. **Scenario B (1 of 3 Out)** — Click **Add Leave → Guided Demo: Scenario B**. The **Brand Capacity Card** evaluates every remaining teammate and states plainly whether the team can absorb coverage.
6. **What-If Simulator** — Toggle **What-If**, stack `"Start 365-day ops"` or emergency leaves, compare before/after gaps, and refresh—zero database rows change.
7. **Master Data & Rules (`/team`, `/brands`, `/assignments`, `/rules`)** — Edit employees (including **Fixed weekly off**), assign multi-brand staff with `"Assign All"`, edit Mon–Sun minimum staffing overrides with the live **14-day demand preview**, and manage global holidays/settings.
8. **History & Hard Publish Block (`/history`)** — Inspect immutable version snapshots, revert changes without rewriting history, export audit CSV, and verify **Publish** stays blocked until `0` errors remain.

---

## Architecture

```mermaid
flowchart LR
  UI["React + Vite + Tailwind\n(Vercel)"] -->|Read master + roster\nWrite master (RLS)| DB["Supabase Postgres\n(Tables + Atomic RPCs + RLS)"]
  UI -->|Intent requests\n(generate, validate,\napply-change, whatif,\nexplain, reset-demo)| EF["Supabase Edge Functions\n(Deno + shared engine.ts)"]
  EF -->|Atomic RPCs\n(service_role)| DB
  EF -.->|Fire-and-forget\nx-webhook-secret| N8N["n8n Workflows\n(Slack + Google Sheets\n+ Daily Keep-Alive)"]
  EF -.->|Grounded facts only\n(fact-checked fallback)| CLAUDE["Anthropic Claude API\n(explain only)"]
```

**Folder layout**
- `src/engine.ts` — Pure TypeScript scheduler, validator, comp-off credit ledger, fairness stats, seeded restarts, and base-plus-log replay engine (zero UI/DB dependencies).
- `src/db.ts`, `src/contracts.ts`, `src/api-handlers.ts` — Shared `snake_case ↔ camelCase` mapping (with 1,000-row pagination), API contracts, and atomic RPC wrappers.
- `src/pages/`, `src/components/`, `src/lib/` — React UI (CRUD, Assignments, Rules, 5 Roster views, Heatmap, Conflicts, What-If, Fairness, History, safe CSV export).
- `supabase/functions/` — Deployable Deno Edge Functions synced from `src/` via `npm run sync:shared`.
- `n8n/` — Exported notification + Google Sheets logger and daily Supabase keep-alive workflows.

---

## Setup & Commands

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Fill in SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY

# 3. Database schema
# Run schema.sql in Supabase SQL Editor (or phase3_rpcs.sql + phase4_schema.sql if upgrading)

# 4. Seed sample data (Dec 2026 PUBLISHED + Jan 2027 DRAFT + parity & RLS checks)
npm run seed

# 5. Verify engine, sync, types, and backend contracts
npm run check          # Phase 1 invariants & 15 randomized stress tests (30-100 employees)
npm run demo           # End-to-end CLI demo (carry-in, comp-off, fairness, round-trip)
npm run test:functions # Live Supabase contract tests (409 conflict, idempotency, What-If)
npm run check:sync     # Verifies src/ matches supabase/functions/_shared/
npm run typecheck      # Strict TypeScript check across engine, backend, and React UI
npm run build          # Production Vite build into dist/

# 6. Local UI
npm run dev

# 7. Deploy Edge Functions (optional secrets for n8n & Claude)
npx supabase functions deploy generate validate apply-change whatif explain reset-demo
```

---

## Environment Variables

| Variable | Where Used | Secret? | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | Seed/scripts/Edge Functions | No | Supabase project root URL |
| `SUPABASE_ANON_KEY` | Scripts / Edge Functions | Public | Read-only anon key under RLS |
| `SUPABASE_SERVICE_ROLE_KEY` | Seed script & Edge Functions | **Yes (server only)** | Atomic RPC writes (`rpc_generate_roster`, `rpc_apply_change`) |
| `VITE_SUPABASE_URL` | React browser bundle | No | Same URL exposed to Vite |
| `VITE_SUPABASE_ANON_KEY` | React browser bundle | Public | Browser client key (anon only) |
| `VITE_FUNCTIONS_URL` | React browser bundle | No | Optional override for `/functions/v1` |
| `N8N_WEBHOOK_URL` | `apply-change` Edge Function | **Yes** | Optional Slack/Sheets webhook endpoint |
| `N8N_WEBHOOK_SECRET` | `apply-change` & n8n | **Yes** | Shared `x-webhook-secret` header |
| `ANTHROPIC_API_KEY` | `explain` Edge Function | **Yes** | Optional Claude conflict explanation key |
| `ANTHROPIC_MODEL` | `explain` Edge Function | No | Defaults to `claude-3-5-haiku-latest` |

---

## Assumptions (All Configurable)

| Assumption | Setting / Schema | Behavior |
|---|---|---|
| Weekly off | `weeklyOffs = 1` | 1 rest day per `Mon–Sun` week (straddling weeks use 6-day carry-in history). |
| Streak vs. weekly-off quota | Built-in rule table | `WEEKLY_OFF` and `LEAVE` satisfy weekly-off quota and break streaks. `COMP_OFF` and `HOLIDAY` break streaks but do **not** replace the weekly off. |
| Comp-off credits | `compOffEarnOnHoliday`, `compOffExpiryDays`, `compOffPolicy` | Working a public holiday earns 1 credit tracked in `comp_off_credits` (FIFO oldest-first, manual redemption). |
| Global holidays | `holidays` table | One global holiday calendar; each process decides whether it observes holidays via `calendar` (`ALL_365`, `DAILY_EXCEPT_PH`, `EXCEPT_SUN_PH`). |
| Pod leads | `leadsCountForCoverage = false` | Excluded from coverage counts and cover pools unless toggled on. |
| Max consecutive days | `maxConsecutive = 6` | Checked across month boundaries using the previous month's last 6 days. |
| Cover caps | `maxCoversPerDay = 1`, `maxCoversPerWeek = 2`, `coverScope = 'POD'` | Same brand first, then same pod. Exceeding weekly cap relaxes by 1 with an explicit note and warning. |
| Fixed weekly-off day | `employees.fixed_weekly_off` | Pinned off placed before flexible offs; beats preferences, never hides a coverage gap. |
| Shifts | `shifts` table (`09:00–18:00`) | Default shift in schema ready for future overlap checks; shift scheduling is out of scope. |
| Demo auth | None | No login required for reviewers. Master tables allow demo edits; roster writes require `service_role` Edge Functions. |

---

## Tell Us How You Think

### 1. How did you model employees, brands, processes, pods, and relationships?
I kept master configuration strictly separate from generated schedules. `pods`, `employees`, `brands`, and `processes` hold the org structure, with `pods.lead_id` pointing to the pod lead and `employees.active` / `brands.active` / `processes.active` supporting archiving without breaking history. Each `process` belongs to one `brand` and stores its client operating calendar (`ALL_365`, `DAILY_EXCEPT_PH`, `EXCEPT_SUN_PH`), default `min_staff`, and weekday overrides (`min_staff_by_weekday`). Assignments are a many-to-many join (`assignments(employee_id, process_id)`), which naturally supports both dedicated multi-process owners and shared multi-employee processes. Generated rosters live separately as a base (`roster_entries`, `roster_covers`) plus an ordered, replayable `roster_changes` log, version snapshots (`roster_versions`), audit records (`roster_audit_log`), and a `comp_off_credits` ledger.

### 2. How does the system generate a roster and check constraints?
First, it builds the demand grid from each process's operating calendar and weekday overrides, then fills fixed employee cells (`LEAVE`, `COMP_OFF`, closed holidays, Sundays off, and `WORK` everywhere else). Next, pinned `fixed_weekly_off` days are placed before flexible weekly offs. Flexible offs are placed greedily, tightest employees first: a day is accepted only if coverage stays at or above the minimum (proposing a capped one-day cover from same brand then same pod if needed), with preferences acting only as tie-breakers. A repair pass breaks runs longer than 6 consecutive days using the last 6 days carried in from the previous month. Finally, `generateBestRoster()` runs 30 seeded restarts and picks the lowest lexicographic score (hard errors → covers → max cover load → preference misses → within-group spread). An independent `validate()` function always decides validity.

### 3. How did you handle single-resource vs multi-employee brands?
Both use the exact same `assignments` table and scheduling engine—no special-case branching. A single-owner brand simply has one employee assigned to all of its processes; a multi-employee brand has multiple people across processes or sharing the same process (such as Bharat Bazaar CS needing 2 people on Mondays and Saturdays). The validator's structural check automatically flags any process where weekly demand exceeds `assigned × (7 - weeklyOffs)`—for example, a sole owner on a 365-day process. During generation and fix ranking, same-brand colleagues are always considered for covers before same-pod floaters, and multi-employee brands naturally get slack-based off placement before single-owner brands consume backup capacity.

### 4. What happens when an employee managing all processes for a brand is unavailable on a required day?
The system never hides the gap or silently invents an assignment. When a leave or manual edit makes a sole owner unavailable, the engine patches that change onto the change log, drops any backup covers that employee was supposed to provide (exposing ripple effects across other brands too), and re-runs the full validator. Every uncovered process-day is flagged as a `COVERAGE_GAP` error grouped by cause, with ranked fixes: (1) swap a colleague's weekly off on the same process, (2) assign an available cover from the same brand then same pod (showing weekly cover load side effects), or (3) escalate to the manager. The manager decides which fix to apply.

### 5. How does the system handle conflicting requirements or insufficient staffing?
Constraints are separated into **hard** rules (coverage minimum, no work on leave, weekly off quota, max consecutive days, valid covers—all `ERROR` severity) and **soft** rules (preferred off day, cover cap relaxation, advance comp-off—`WARNING` severity). A roster with any hard error is never labeled valid and is hard-blocked from publishing both in the UI and inside the server-side `apply-change` RPC (`422` if errors remain or if the draft is stale). When a rule conflict is structurally impossible—such as a sole 365-day owner with no pod mates or a pinned off day blocking required coverage—the engine records the conflict explicitly, surfaces ranked options, and forces a human decision.

### 6. What did you automate vs leave under human control, and why?
I automated demand calculation, pinned and greedy weekly-off placement, one-day weekly-off cover proposals, consecutive-day repair, full independent validation, suggestion ranking, fairness computation, and optional post-commit Slack/Sheets notifications. I left human control over approving leave-gap covers, applying suggestions, editing cells, deciding comp-off redemptions, overriding rules, and publishing. The reason is practical accountability: pulling someone into extra backup work affects real workloads, and the assignment rightly warns against silently outputting an invalid or surprising roster. Every manual decision goes through the change log with a reason, optimistic version check (`409`), and audit trail.

### 7. If the company doubled in size, what would you change?
At 60–100+ employees, the current greedy solver with 30 restarts still runs in seconds locally (median `1.6s`, worst `6.3s` in our 15-dataset stress test), but it can exceed tight Edge Function CPU budgets. I would move roster generation to an asynchronous background job backed by a constraint-programming solver (OR-Tools CP-SAT) for globally balanced assignments, add incremental validation instead of scanning the full month on every edit, introduce proper authentication with pod-lead vs. ops-manager roles, add per-brand holiday calendars and real multi-shift overlap checks, and virtualize the grid rows beyond ~100 employees.

### 8. With one more week, what would you improve first?
I would benchmark the greedy generator against an **OR-Tools CP-SAT** model on the same randomized datasets from `check.ts`. Because greedy places offs one person at a time, it cannot guarantee finding a valid schedule when tightly interlocked multi-brand constraints exist, nor can it prove optimality—that is the single biggest technical limitation of this design. I would run both solvers across varying sizes and tightness, compare unresolved gaps, total covers, within-group fairness spread, and runtime, and use the data to decide whether to keep greedy as the fast default while offering CP-SAT as an optional optimizer for tough months. Either way, the independent TypeScript validator remains the gatekeeper for both.

---

## Known Limitations & What's Next

- **Greedy solver isn't proven optimal** on tightly interlocked multi-brand constraints (addressed by Q8 benchmark plan).
- **Single default shift (`09:00–18:00`)** exists in schema; multi-shift overlap scheduling is not yet built.
- **Global holiday calendar** only (per-brand calendars are out of scope).
- **No login/RBAC** for evaluator convenience; public master-data writes are recoverable via the **Reset Demo Data** button.
- **Optional integrations (n8n & Claude Explain)** require setting server-side secrets in Supabase Edge Functions; the core app works identically with deterministic fallbacks if either is off.
