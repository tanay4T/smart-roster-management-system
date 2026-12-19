# Smart Roster Management System

A full-stack scheduling and constraint-validation web application built for operations managers running D2C support across multiple brands, pods, and processes. It separates each client's **operating calendar** (when coverage is required) from each **employee's schedule** (when a specific person works or rests), generates monthly rosters with a deterministic greedy solver + seeded restarts, runs an **independent validator** that hard-blocks invalid rosters from publishing, and manages changes (sudden leaves, manual edits, what-if scenarios) through a versioned **base + replayable change log** without rebuilding the whole month.

- **Live Application URL:** https://smart-roster-management-system-sandy-nine.vercel.app
- **GitHub Repository:** https://github.com/tanay4T/smart-roster-management-system
- **Login Credentials:** None (public demo with a **Reset Demo Data** button in the top banner)
- **Preloaded Sample Dataset:** `33` employees (`5` pod leads + `28` operators), `5` pods, `25` brands (`20` single-owner = 80%, `5` multi-employee = 20%), `41` processes, `43` assignments.
  - **December 2026:** Seeded as `PUBLISHED` (`0` errors) so January has real 6-day cross-month carry-in history.
  - **January 2027:** Seeded as `DRAFT` with `8` leave-caused coverage gaps ready to inspect, resolve, and publish.

---

## Quick Tour (3 Minutes)

1. **Company & Coverage Grids (`/roster?month=2027-01`)** — View all 33 employees grouped by pod alongside the aligned **Coverage Heatmap** (`Green` staffed, `Amber` met via stand-in cover, `Red` gap, `Grey —` closed).
2. **Conflicts Panel (Right Side)** — Errors are grouped by cause (default), with `Date`, `Brand`, and `Flat` toggles plus a dedicated **Review covers** tab showing per-person cover load. Click any error to jump to and pulse the exact cell.
3. **5 URL-Driven Views + Fairness** — Switch between `Company`, `Pod`, `Brand` (shows stand-in covers and `"also on"` chips), `Process`, `Employee` (Mon–Sun month calendar), and `Fairness` (grouped by operating calendar pattern).
4. **Scenario A (Sole Owner Leave)** — Click **Add Leave → Guided Demo: Scenario A**. Zenith Apparel (`365-day`, single owner) flags a gap with ranked cover suggestions; apply the top cover to clear it.
5. **Scenario B (1 of 3 Out)** — Click **Add Leave → Guided Demo: Scenario B**. The **Brand Capacity Card** evaluates every remaining teammate and states plainly whether the team can absorb coverage.
6. **What-If Simulator** — Toggle **What-If**, stack `"Start 365-day ops"` or emergency leaves, compare before/after gaps, and refresh—zero database rows change.
7. **Master Data & Rules (`/team`, `/brands`, `/assignments`, `/rules`)** — Edit employees (including **Fixed weekly off**), assign multi-brand staff with `"Assign All"`, configure Mon–Sun minimum staffing overrides with the live **14-day demand preview**, and manage global holidays/settings.
8. **History & Hard Publish Block (`/history`)** — Inspect immutable version snapshots, revert changes without rewriting history, export audit CSV, and confirm **Publish** stays blocked until `0` errors remain.

---

## Tech Stack & Dependencies

### Runtime Dependencies (`package.json`)
| Package | Version / Role |
|---|---|
| `react`, `react-dom` | UI rendering (`React 19`) |
| `react-router-dom` | Client-side routing + URL-synced state (`?month=&view=&filter=&cell=&issue=`) |
| `@tanstack/react-query` | Data fetching, caching, `keepPreviousData` smooth view transitions |
| `@tanstack/react-table` (`^8.21.2`) | Searchable, sortable CRUD tables |
| `lucide-react` | Icon set |
| `@supabase/supabase-js` | PostgreSQL client (anon read / master-edit in browser; `service_role` in server routes) |
| `dotenv` | Loads `.env` for local scripts and Vite server middleware |

### Build & Dev Dependencies
| Package | Role |
|---|---|
| `vite` | Frontend bundler, HMR dev server, and local `/api/*` SSR middleware |
| `@vitejs/plugin-react` | React Fast Refresh + JSX transform |
| `tailwindcss`, `@tailwindcss/vite` | Utility-first CSS styling (Tailwind v4) |
| `typescript` (`^5.6.0`) | Strict type checking across engine, backend handlers, and React UI |
| `tsx` (`^4.19.0`) | Runs TypeScript CLI scripts (`check.ts`, `demo.ts`, `seed-db.ts`, `test-functions.ts`) |
| `esbuild` | Bundles `src/server-dispatch.ts` into standalone ESM `api/_dispatch.mjs` for Vercel Serverless Functions |
| `@types/node`, `@types/react`, `@types/react-dom` | TypeScript definitions |

### Infrastructure
- **Database:** Supabase PostgreSQL (with Row-Level Security + atomic PL/pgSQL RPCs + stale-roster triggers)
- **Hosting & Serverless API:** Vercel (static `dist/` + `/api/[fn].mjs` serverless dispatcher)
- **Optional Supabase Edge Functions:** Deno functions synced from `src/` via `scripts/sync-shared.mjs`
- **Optional Automation & AI:** Exported `n8n` workflows (Slack + Google Sheets + daily Supabase keep-alive) and optional Anthropic Claude API conflict explainer (deterministic fallback when unset)

---

## Architecture

```mermaid
flowchart LR
  UI["React + Vite + Tailwind\n(Vercel Static SPA)"] -->|Read master & roster\nWrite master (RLS)| DB["Supabase Postgres\n(Tables + Atomic RPCs + RLS)"]
  UI -->|POST /api/*\n(generate, validate,\napply-change, whatif,\nexplain, reset-demo)| API["Unified Server Backend\n(Vercel /api/[fn].mjs\nor Vite Dev Middleware\nor Supabase Edge Functions)"]
  API -->|Atomic RPCs\n(service_role only)| DB
  API -.->|Fire-and-forget\nx-webhook-secret| N8N["n8n Workflows\n(Slack + Google Sheets\n+ Daily Keep-Alive)"]
  API -.->|Grounded facts only\n(fact-checked fallback)| CLAUDE["Anthropic Claude API\n(explain only)"]
```

### Repository Structure (A–Z)

```text
smart-roster-management-system/
├── api/
│   ├── [fn].mjs                    # Vercel Serverless Function entrypoint (ESM)
│   └── _dispatch.mjs               # Pre-bundled pure ESM backend dispatcher (via esbuild)
├── n8n/
│   ├── roster-notifications.json   # Webhook -> secret check -> Slack + Google Sheets
│   └── supabase-keepalive.json     # Daily cron ping to prevent free-tier pausing
├── scripts/
│   ├── build-api.mjs               # Bundles src/server-dispatch.ts -> api/_dispatch.mjs
│   └── sync-shared.mjs             # Syncs src/ modules -> supabase/functions/_shared/
├── src/
│   ├── engine.ts                   # Pure TS scheduler, validator, credit ledger, fairness, replay
│   ├── contracts.ts                # Shared request/response types & error codes
│   ├── db.ts                       # snake_case <-> camelCase mapping, 1000-row pagination, RPC wrappers
│   ├── api-handlers.ts             # Core generate, validate, apply-change, whatif handlers
│   ├── server-dispatch.ts          # Unified Node dispatcher (+ explain & reset-demo)
│   ├── seed.ts                     # Canonical 33-employee / 25-brand / 41-process dataset
│   ├── seed-db.ts                  # Idempotent Supabase seeder + 5 verification checks
│   ├── check.ts                    # Invariants + 15 randomized stress tests (30–100 employees)
│   ├── demo.ts                     # CLI walkthrough (carry-in, comp-off, Change A/B, round-trip)
│   ├── test-functions.ts           # Live Supabase contract tests (409, idempotency, What-If)
│   ├── lib/
│   │   ├── supabase.ts             # Browser Supabase client + FUNCTIONS_URL (/api default)
│   │   ├── api.ts                  # Master-data CRUD, impact checks, Edge/API invoke helper
│   │   ├── roster-api.ts           # Roster snapshot loader + O(1) precomputed lookup maps
│   │   ├── operations-api.ts       # Shared change helper, dry-run, What-If, capacity card, history
│   │   └── export-csv.ts           # UTF-8 BOM + formula-injection-safe CSV exporters
│   ├── hooks/
│   │   └── useRosterData.ts        # TanStack Query hooks (keepPreviousData)
│   ├── components/
│   │   ├── Layout.tsx              # App shell, sidebar, URL month picker, health/demo/stale banners
│   │   ├── ui.tsx                  # Reusable Button, Badge, Card, SlideOver, ConfirmDialog, DataTable
│   │   ├── RosterGrid.tsx          # Sticky pod-grouped roster grid, letter codes, legend, arrow nav
│   │   ├── CoverageHeatmap.tsx     # 4-state heatmap, brand rollups, gaps-only toggle, risk badges
│   │   ├── ConflictsPanel.tsx      # Cause-grouped conflicts, Review covers tab, Apply & Explain
│   │   ├── DetailDrawer.tsx        # Manual edit with 300ms dry-run preview, Swap Off, Explain
│   │   ├── EmployeeCalendar.tsx    # Mon–Sun employee month calendar + fairness badges
│   │   ├── LeaveModal.tsx          # Guided Demo A/B, live ripple preview, Brand Capacity Card
│   │   ├── WhatIfPanel.tsx         # Stackable read-only simulation scenarios + Apply for Real
│   │   └── FairnessPanel.tsx       # Grouped fairness metrics, >1 std dev outliers, CSS bars
│   ├── pages/
│   │   ├── RosterPage.tsx          # Main roster workspace (5 views + Fairness + What-If + Publish)
│   │   ├── TeamPage.tsx            # Employees (fixed/preferred off) & Pods CRUD
│   │   ├── BrandsPage.tsx          # Brands & Processes CRUD + structural risk badges
│   │   ├── AssignmentsPage.tsx     # By-Brand (Assign All shortcut) & By-Employee assignments
│   │   ├── RulesPage.tsx           # Calendars, weekday overrides, 14-day preview, holidays, settings
│   │   ├── HistoryPage.tsx         # Version timeline, Change Log with Revert, Audit Log + CSV
│   │   └── Placeholders.tsx        # 404 NotFound page
│   ├── App.tsx                     # React Router + QueryClient + ToastProvider
│   ├── main.tsx                    # React entrypoint
│   └── index.css                   # Tailwind v4 entrypoint
├── supabase/
│   ├── functions/                  # Deployable Deno Edge Functions (generate, validate, apply-change, whatif, explain, reset-demo)
│   ├── phase3_rpcs.sql             # Incremental RPC patch
│   └── phase4_schema.sql           # Incremental active/fixed_weekly_off/stale_since trigger patch
├── schema.sql                      # Complete PostgreSQL schema (source of truth)
├── vercel.json                     # SPA rewrite excluding /api/*
├── vite.config.ts                  # Vite config + local /api/* SSR middleware
├── tsconfig.json                   # Strict TypeScript config
└── .env.example                    # Environment variable placeholders
```

---

## Database Schema & Security

- **Master Tables** (browser read/write under RLS for the no-login demo; reset via **Reset Demo Data**):
  - `shifts` (default `09:00–18:00`), `pods` (`lead_id`, `active`), `employees` (`pod_id`, `is_lead`, `preferred_off`, `fixed_weekly_off`, `active`), `brands` (`active`), `processes` (`calendar`, `min_staff >= 0`, `min_staff_by_weekday`, `shift_id`, `active`), `assignments` (M:N), `holidays` (global), `leaves` (`source_change_id`), `settings`.
- **Roster & Audit Tables** (browser **read-only** under RLS; writes require `service_role` inside atomic RPCs):
  - `rosters` (partial unique index: at most **1 `PUBLISHED` roster per month**; `stale_since` auto-updated by DB trigger whenever any master table changes).
  - `roster_entries`, `roster_covers` (base roster), `roster_changes` (ordered, replayable log with `active` flag for soft-revert), `roster_versions` (immutable snapshots with unique `(roster_id, request_id)` idempotency), `roster_audit_log`, `comp_off_credits` (FIFO credit ledger).
- **Atomic RPCs:** `rpc_generate_roster(payload)` and `rpc_apply_change(payload)` execute with row-level `FOR UPDATE` locking, optimistic version checking (`VERSION_CONFLICT`), `request_id` idempotency, and hard server-side publish blocking (`PUBLISH_BLOCKED`).

---

## API Endpoints (`/api/*` & Edge Functions)

| Endpoint | Client Key | Purpose |
|---|---|---|
| `POST /api/generate` | `service_role` | Generates draft with 30 seeded restarts + carry-in; refuses `PUBLISHED` months (`409 PUBLISHED_LOCKED`). |
| `POST /api/validate` | `anon` (read-only) | Validates by reference or dry-run `proposedEdits` with optional diff; never writes. |
| `POST /api/apply-change` | `service_role` | Handles `ADD_LEAVE`, `REMOVE_LEAVE`, `REVERT_CHANGE`, `MANUAL_EDIT`, `APPLY_SUGGESTION` (recomputed server-side by ID), and `PUBLISH` (`422` if errors remain or stale). |
| `POST /api/whatif` | `anon` (read-only) | Simulates leaves, calendar/min-staff changes, or employee removals; zero DB writes. |
| `POST /api/explain` | `anon` (read-only) | Optional grounded Claude explanation with fact-check and deterministic validator fallback. |
| `POST /api/reset-demo` | `service_role` | Atomically resets master data + `2026-12` (`PUBLISHED`) + `2027-01` (`DRAFT`). |

---

## Scheduling & Validation Rules

### Day-Type Rule Table
| Day Type | Breaks Consecutive Working Streak (max 6)? | Satisfies Weekly-Off Quota (1 / Mon–Sun week)? |
|---|---|---|
| `WEEKLY_OFF` | Yes | Yes |
| `LEAVE` (planned) | Yes | Yes |
| `COMP_OFF` | Yes | **No** (extra rest earned from prior holiday work) |
| `HOLIDAY` (process closed) | Yes | No |
| `WORK` | No | No |

### Restart Scoring (Lexicographic, Lower is Better)
1. `hardErrors` (`COVERAGE_GAP`, `NO_WEEKLY_OFF`, `MAX_CONSECUTIVE`, `WORK_ON_LEAVE`, `COVER_INVALID`, `NO_STAFF`)
2. `coversUsed`
3. `maxCoverLoad` (heaviest individual cover count)
4. `preferenceMisses`
5. `workingDaysSpread` (summed within comparable calendar groups)

---

## Setup, Verification & Deployment

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Fill in SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY

# 3. Apply database schema
# Run schema.sql in Supabase SQL Editor

# 4. Seed sample data (Dec 2026 PUBLISHED + Jan 2027 DRAFT + parity & RLS checks)
npm run seed

# 5. Run checks & tests
npm run check          # Phase 1 invariants + 15 randomized stress tests (30–100 employees)
npm run demo           # End-to-end CLI demo (carry-in, comp-off, fairness, round-trip)
npm run test:functions # Live Supabase contract tests (409 conflict, idempotency, What-If)
npm run check:sync     # Verifies src/ matches supabase/functions/_shared/
npm run typecheck      # Strict TypeScript check across engine, API, and React UI
npm run build          # Bundles api/_dispatch.mjs + Vite production build into dist/

# 6. Run locally (includes live /api/* server middleware)
npm run dev
```

---

## Environment Variables

| Variable | Where Used | Secret? | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | Seed script, `/api/*`, Edge Functions | No | Supabase project root URL |
| `SUPABASE_ANON_KEY` | Scripts, `/api/*`, Edge Functions | Public | Read-only anon key under RLS |
| `SUPABASE_SERVICE_ROLE_KEY` | Seed script, `/api/*`, Edge Functions | **Yes (server only)** | Atomic RPC writes (`rpc_generate_roster`, `rpc_apply_change`) |
| `VITE_SUPABASE_URL` | React browser bundle | No | Same URL exposed to Vite |
| `VITE_SUPABASE_ANON_KEY` | React browser bundle | Public | Browser client key (anon only) |
| `VITE_FUNCTIONS_URL` | React browser bundle | No | Optional override; defaults to `/api` (Vercel/Vite) |
| `N8N_WEBHOOK_URL` | Edge Function webhook | **Yes** | Optional Slack/Sheets webhook endpoint |
| `N8N_WEBHOOK_SECRET` | Edge Function & n8n | **Yes** | Shared `x-webhook-secret` header |
| `ANTHROPIC_API_KEY` | `explain` route | **Yes** | Optional Claude conflict explanation key |
| `ANTHROPIC_MODEL` | `explain` route | No | Defaults to `claude-3-5-haiku-latest` |

---

## Assumptions (All Configurable)

| Assumption | Setting / Schema | Behavior |
|---|---|---|
| Weekly off | `weeklyOffs = 1` | 1 rest day per `Mon–Sun` week (straddling weeks use 6-day carry-in history). |
| Streak vs. weekly-off quota | Built-in rule table | `WEEKLY_OFF` and `LEAVE` satisfy quota and break streaks; `COMP_OFF` and `HOLIDAY` break streaks only. |
| Comp-off credits | `compOffEarnOnHoliday`, `compOffExpiryDays`, `compOffPolicy` | Holiday work earns 1 credit tracked in `comp_off_credits` (FIFO, manual redemption). |
| Global holidays | `holidays` table | One global calendar; each process decides whether it observes holidays via `calendar`. |
| Pod leads | `leadsCountForCoverage = false` | Excluded from coverage counts and backup pools unless toggled on. |
| Max consecutive days | `maxConsecutive = 6` | Checked across month boundaries using the previous month's last 6 days. |
| Cover caps | `maxCoversPerDay = 1`, `maxCoversPerWeek = 2`, `coverScope = 'POD'` | Same brand first, then same pod. Exceeding weekly cap relaxes by 1 with an explicit note and warning. |
| Fixed weekly-off day | `employees.fixed_weekly_off` | Placed before flexible offs; beats preferences, never hides a coverage gap. |
| Shifts | `shifts` table (`09:00–18:00`) | Default shift in schema ready for future overlap checks; multi-shift scheduling is out of scope. |
| Demo auth | None | No login required; master edits are public and recoverable via **Reset Demo Data**. |

---

## Tell Us How You Think

### 1. How did you model employees, brands, processes, pods, and relationships?
I kept master configuration strictly separate from generated schedules. `pods`, `employees`, `brands`, and `processes` hold the org structure, with `pods.lead_id` pointing to the pod lead and `active` flags supporting archiving without breaking history. Each `process` belongs to one `brand` and stores its client operating calendar (`ALL_365`, `DAILY_EXCEPT_PH`, `EXCEPT_SUN_PH`), default `min_staff`, and weekday overrides (`min_staff_by_weekday`). Assignments are a many-to-many join (`assignments(employee_id, process_id)`), which naturally supports both dedicated multi-process owners and shared multi-employee processes. Generated rosters live separately as a base (`roster_entries`, `roster_covers`) plus an ordered, replayable `roster_changes` log, version snapshots (`roster_versions`), audit records (`roster_audit_log`), and a `comp_off_credits` ledger.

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
At 60–100+ employees, the current greedy solver with 30 restarts still runs in seconds locally (median `1.6s`, worst `6.3s` in our 15-dataset stress test), but it can exceed tight serverless CPU budgets. I would move roster generation to an asynchronous background job backed by a constraint-programming solver (OR-Tools CP-SAT) for globally balanced assignments, add incremental validation instead of scanning the full month on every edit, introduce proper authentication with pod-lead vs. ops-manager roles, add per-brand holiday calendars and real multi-shift overlap checks, and virtualize the grid rows beyond ~100 employees.

### 8. With one more week, what would you improve first?
I would benchmark the greedy generator against an **OR-Tools CP-SAT** model on the same randomized datasets from `check.ts`. Because greedy places offs one person at a time, it cannot guarantee finding a valid schedule when tightly interlocked multi-brand constraints exist, nor can it prove optimality—that is the single biggest technical limitation of this design. I would run both solvers across varying sizes and tightness, compare unresolved gaps, total covers, within-group fairness spread, and runtime, and use the data to decide whether to keep greedy as the fast default while offering CP-SAT as an optional optimizer for tough months. Either way, the independent TypeScript validator remains the gatekeeper for both.

---

## Known Limitations & What's Next

- **Greedy solver isn't proven optimal** on tightly interlocked multi-brand constraints (addressed by Q8 benchmark plan).
- **Single default shift (`09:00–18:00`)** exists in schema; multi-shift overlap scheduling is not yet built.
- **Global holiday calendar** only (per-brand calendars are out of scope).
- **No login/RBAC** for evaluator convenience; public master-data writes are recoverable via the **Reset Demo Data** button.
- **Optional integrations (n8n & Claude Explain)** require setting server-side secrets; the core app works identically with deterministic fallbacks if either is off.
