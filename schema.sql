-- =====================================================================
-- Smart Roster Management System - Supabase / PostgreSQL Schema
-- Source of truth for DB structure, constraints, indexes, and RLS.
-- =====================================================================

-- ---------- Enums ----------
do $$ begin
  create type calendar_type as enum ('ALL_365', 'DAILY_EXCEPT_PH', 'EXCEPT_SUN_PH');
exception when duplicate_object then null; end $$;

do $$ begin
  create type day_status as enum ('WORK', 'WEEKLY_OFF', 'HOLIDAY', 'LEAVE', 'COMP_OFF');
exception when duplicate_object then null; end $$;

-- ---------- Master Data ----------
create table if not exists shifts (
  id text primary key default ('sh_' || replace(gen_random_uuid()::text, '-', '')),
  name text not null,
  start_time text not null,
  end_time text not null
);

insert into shifts (id, name, start_time, end_time)
values ('default', 'Standard Day Shift', '09:00', '18:00')
on conflict (id) do nothing;

create table if not exists pods (
  id text primary key default ('pod_' || replace(gen_random_uuid()::text, '-', '')),
  name text not null,
  lead_id text,
  active boolean not null default true
);

create table if not exists employees (
  id text primary key default ('emp_' || replace(gen_random_uuid()::text, '-', '')),
  name text not null,
  pod_id text not null references pods(id),
  is_lead boolean not null default false,
  preferred_off smallint check (preferred_off between 0 and 6),
  fixed_weekly_off smallint check (fixed_weekly_off between 0 and 6),
  active boolean not null default true
);

do $$ begin
  alter table pods
    add constraint pods_lead_fk foreign key (lead_id) references employees(id) on delete set null;
exception when duplicate_object then null; end $$;

create table if not exists brands (
  id text primary key default ('brd_' || replace(gen_random_uuid()::text, '-', '')),
  name text not null,
  active boolean not null default true
);

create table if not exists processes (
  id text primary key default ('prc_' || replace(gen_random_uuid()::text, '-', '')),
  brand_id text not null references brands(id) on delete cascade,
  name text not null,
  calendar calendar_type not null,
  min_staff int not null default 1 check (min_staff >= 0),
  min_staff_by_weekday jsonb not null default '{}',
  shift_id text not null default 'default' references shifts(id),
  active boolean not null default true
);

create table if not exists assignments (
  employee_id text not null references employees(id) on delete cascade,
  process_id text not null references processes(id) on delete cascade,
  primary key (employee_id, process_id)
);

create table if not exists holidays (
  date date primary key,
  name text not null
);

create table if not exists leaves (
  employee_id text not null references employees(id) on delete cascade,
  date date not null,
  type text not null check (type in ('PLANNED', 'COMP_OFF')),
  source_change_id uuid,
  primary key (employee_id, date)
);

create table if not exists settings (
  key text primary key,
  value jsonb not null
);

-- ---------- Roster & Change-Log Tables ----------
create table if not exists rosters (
  id uuid primary key default gen_random_uuid(),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  status text not null default 'DRAFT' check (status in ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  seed int,
  settings jsonb not null default '{}',
  notes jsonb not null default '[]',
  prev_roster_id uuid references rosters(id) on delete set null,
  stale_since timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_rosters_one_published_per_month
  on rosters(month) where (status = 'PUBLISHED');

create table if not exists roster_entries (
  roster_id uuid not null references rosters(id) on delete cascade,
  employee_id text not null references employees(id) on delete cascade,
  date date not null,
  status day_status not null,
  locked boolean not null default false,
  primary key (roster_id, employee_id, date)
);

create table if not exists roster_covers (
  roster_id uuid not null references rosters(id) on delete cascade,
  employee_id text not null references employees(id) on delete cascade,
  process_id text not null references processes(id) on delete cascade,
  date date not null,
  primary key (roster_id, employee_id, process_id, date)
);

create table if not exists roster_changes (
  id uuid primary key default gen_random_uuid(),
  roster_id uuid not null references rosters(id) on delete cascade,
  seq int not null,
  type text not null check (type in ('LEAVE', 'MANUAL_EDIT', 'APPLIED_SUGGESTION')),
  payload jsonb not null,
  reason text,
  request_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (roster_id, seq)
);

do $$ begin
  alter table leaves
    add constraint leaves_source_change_fk foreign key (source_change_id) references roster_changes(id) on delete set null;
exception when duplicate_object then null; end $$;

create table if not exists roster_versions (
  id uuid primary key default gen_random_uuid(),
  roster_id uuid not null references rosters(id) on delete cascade,
  version int not null check (version >= 1),
  reason text not null,
  request_id text,
  snapshot jsonb not null,
  error_count int not null default 0 check (error_count >= 0),
  warning_count int not null default 0 check (warning_count >= 0),
  created_by text not null default 'manager',
  created_at timestamptz not null default now(),
  unique (roster_id, version)
);

create unique index if not exists idx_roster_versions_req
  on roster_versions(roster_id, request_id) where request_id is not null;

create table if not exists roster_audit_log (
  id uuid primary key default gen_random_uuid(),
  roster_id uuid not null references rosters(id) on delete cascade,
  action text not null,
  actor text not null default 'manager',
  before_summary jsonb,
  after_summary jsonb,
  created_at timestamptz not null default now()
);

create table if not exists comp_off_credits (
  id text primary key default ('cred_' || replace(gen_random_uuid()::text, '-', '')),
  employee_id text not null references employees(id) on delete cascade,
  earned_date date not null,
  expiry_date date not null,
  used_date date,
  reason text,
  source_roster_id uuid references rosters(id) on delete set null,
  unique (employee_id, earned_date)
);

-- ---------- Performance Indexes ----------
create index if not exists idx_assignments_process on assignments(process_id);
create index if not exists idx_leaves_date on leaves(date);
create index if not exists idx_roster_entries_roster_date on roster_entries(roster_id, date);
create index if not exists idx_roster_covers_roster_date on roster_covers(roster_id, date);
create index if not exists idx_roster_changes_active on roster_changes(roster_id, active, seq);
create index if not exists idx_roster_audit_roster on roster_audit_log(roster_id, created_at desc);
create index if not exists idx_comp_off_credits_emp on comp_off_credits(employee_id, earned_date);

-- ---------- Row Level Security (RLS) ----------
-- Master tables: browser read/write (no login in demo; reset endpoint restores seed data).
alter table shifts enable row level security;
alter table pods enable row level security;
alter table employees enable row level security;
alter table brands enable row level security;
alter table processes enable row level security;
alter table assignments enable row level security;
alter table holidays enable row level security;
alter table leaves enable row level security;
alter table settings enable row level security;

drop policy if exists "master_all_shifts" on shifts;
create policy "master_all_shifts" on shifts for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_pods" on pods;
create policy "master_all_pods" on pods for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_employees" on employees;
create policy "master_all_employees" on employees for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_brands" on brands;
create policy "master_all_brands" on brands for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_processes" on processes;
create policy "master_all_processes" on processes for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_assignments" on assignments;
create policy "master_all_assignments" on assignments for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_holidays" on holidays;
create policy "master_all_holidays" on holidays for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_leaves" on leaves;
create policy "master_all_leaves" on leaves for all to anon, authenticated using (true) with check (true);
drop policy if exists "master_all_settings" on settings;
create policy "master_all_settings" on settings for all to anon, authenticated using (true) with check (true);

-- Roster tables: browser read-only; writes require service_role (Edge Functions / seed).
alter table rosters enable row level security;
alter table roster_entries enable row level security;
alter table roster_covers enable row level security;
alter table roster_changes enable row level security;
alter table roster_versions enable row level security;
alter table roster_audit_log enable row level security;
alter table comp_off_credits enable row level security;

drop policy if exists "roster_read_rosters" on rosters;
create policy "roster_read_rosters" on rosters for select to anon, authenticated using (true);
drop policy if exists "roster_read_entries" on roster_entries;
create policy "roster_read_entries" on roster_entries for select to anon, authenticated using (true);
drop policy if exists "roster_read_covers" on roster_covers;
create policy "roster_read_covers" on roster_covers for select to anon, authenticated using (true);
drop policy if exists "roster_read_changes" on roster_changes;
create policy "roster_read_changes" on roster_changes for select to anon, authenticated using (true);
drop policy if exists "roster_read_versions" on roster_versions;
create policy "roster_read_versions" on roster_versions for select to anon, authenticated using (true);
drop policy if exists "roster_read_audit" on roster_audit_log;
create policy "roster_read_audit" on roster_audit_log for select to anon, authenticated using (true);
drop policy if exists "roster_read_credits" on comp_off_credits;
create policy "roster_read_credits" on comp_off_credits for select to anon, authenticated using (true);

-- ---------- Atomic Write RPCs (service_role only) ----------
create or replace function rpc_generate_roster(payload jsonb)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_month text := payload->>'month';
  v_status text := coalesce(payload->>'status', 'DRAFT');
  v_roster_id uuid;
begin
  if v_status = 'PUBLISHED' and exists (select 1 from rosters where month = v_month and status = 'PUBLISHED') then
    raise exception 'PUBLISHED_LOCKED';
  end if;
  if v_status = 'DRAFT' and exists (select 1 from rosters where month = v_month and status = 'PUBLISHED') then
    raise exception 'PUBLISHED_LOCKED';
  end if;

  if v_status = 'DRAFT' then
    update rosters set status = 'ARCHIVED' where month = v_month and status = 'DRAFT';
  end if;

  insert into rosters (month, status, seed, settings, notes, prev_roster_id)
  values (
    v_month,
    v_status,
    (payload->>'seed')::int,
    coalesce(payload->'settings', '{}'::jsonb),
    coalesce(payload->'notes', '[]'::jsonb),
    nullif(payload->>'prev_roster_id', '')::uuid
  )
  returning id into v_roster_id;

  if jsonb_array_length(coalesce(payload->'entries', '[]'::jsonb)) > 0 then
    insert into roster_entries (roster_id, employee_id, date, status, locked)
    select v_roster_id, x.employee_id, x.date::date, x.status::day_status, coalesce(x.locked, false)
    from jsonb_to_recordset(payload->'entries') as x(employee_id text, date text, status text, locked boolean);
  end if;

  if jsonb_array_length(coalesce(payload->'covers', '[]'::jsonb)) > 0 then
    insert into roster_covers (roster_id, employee_id, process_id, date)
    select v_roster_id, x.employee_id, x.process_id, x.date::date
    from jsonb_to_recordset(payload->'covers') as x(employee_id text, process_id text, date text);
  end if;

  insert into roster_versions (roster_id, version, reason, request_id, snapshot, error_count, warning_count, created_by)
  values (
    v_roster_id,
    1,
    coalesce(payload->>'reason', 'Initial generation'),
    nullif(payload->>'request_id', ''),
    payload->'snapshot',
    coalesce((payload->>'error_count')::int, 0),
    coalesce((payload->>'warning_count')::int, 0),
    coalesce(payload->>'actor', 'manager')
  );

  insert into roster_audit_log (roster_id, action, actor, before_summary, after_summary)
  values (
    v_roster_id,
    case when v_status = 'PUBLISHED' then 'GENERATE_AND_PUBLISH' else 'GENERATE_DRAFT' end,
    coalesce(payload->>'actor', 'manager'),
    null,
    jsonb_build_object(
      'month', v_month,
      'status', v_status,
      'errors', coalesce((payload->>'error_count')::int, 0),
      'warnings', coalesce((payload->>'warning_count')::int, 0),
      'covers', jsonb_array_length(coalesce(payload->'covers', '[]'::jsonb))
    )
  );

  if jsonb_array_length(coalesce(payload->'credits_earned', '[]'::jsonb)) > 0 then
    insert into comp_off_credits (id, employee_id, earned_date, expiry_date, used_date, reason, source_roster_id)
    select x.id, x.employee_id, x.earned_date::date, x.expiry_date::date, nullif(x.used_date, '')::date, x.reason, v_roster_id
    from jsonb_to_recordset(payload->'credits_earned')
      as x(id text, employee_id text, earned_date text, expiry_date text, used_date text, reason text)
    on conflict (employee_id, earned_date) do update
      set used_date = excluded.used_date,
          expiry_date = excluded.expiry_date,
          reason = excluded.reason,
          source_roster_id = v_roster_id;
  end if;

  if jsonb_array_length(coalesce(payload->'credits_used', '[]'::jsonb)) > 0 then
    update comp_off_credits c
    set used_date = x.used_date::date
    from jsonb_to_recordset(payload->'credits_used') as x(employee_id text, earned_date text, used_date text)
    where c.employee_id = x.employee_id and c.earned_date = x.earned_date::date;
  end if;

  return jsonb_build_object('roster_id', v_roster_id, 'version', 1);
end;
$$;

create or replace function rpc_apply_change(payload jsonb)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_payload jsonb := rpc_apply_change.payload;
  v_roster_id uuid := (v_payload->>'roster_id')::uuid;
  v_expected_version int := (v_payload->>'expected_version')::int;
  v_action_mode text := v_payload->>'action_mode';
  v_request_id text := nullif(v_payload->>'request_id', '');
  v_status text;
  v_latest_version int;
  v_next_seq int;
  v_new_change_id uuid;
  v_existing_ver record;
  v_error_count int := coalesce((v_payload->>'error_count')::int, 0);
begin
  select status into v_status from rosters where id = v_roster_id for update;
  if not found then
    raise exception 'NOT_FOUND';
  end if;
  if v_status = 'ARCHIVED' then
    raise exception 'ARCHIVED';
  end if;

  if v_request_id is not null then
    select version, snapshot, error_count, warning_count
      into v_existing_ver
      from roster_versions
      where roster_id = v_roster_id and request_id = v_request_id;
    if found then
      return jsonb_build_object(
        'roster_id', v_roster_id,
        'version', v_existing_ver.version,
        'idempotent', true,
        'snapshot', v_existing_ver.snapshot,
        'error_count', v_existing_ver.error_count,
        'warning_count', v_existing_ver.warning_count
      );
    end if;
  end if;

  select coalesce(max(version), 0) into v_latest_version from roster_versions where roster_id = v_roster_id;
  if v_latest_version <> v_expected_version then
    raise exception 'VERSION_CONFLICT:%', v_latest_version;
  end if;

  if v_action_mode = 'ADD' then
    select coalesce(max(seq), 0) + 1 into v_next_seq from roster_changes where roster_id = v_roster_id;
    insert into roster_changes (roster_id, seq, type, payload, reason, request_id, active)
    values (
      v_roster_id,
      v_next_seq,
      v_payload->>'change_type',
      v_payload->'change_payload',
      v_payload->>'reason',
      v_request_id,
      true
    )
    returning id into v_new_change_id;
  elsif v_action_mode = 'DEACTIVATE' then
    update roster_changes
      set active = false
      where id = (v_payload->>'change_id')::uuid and roster_id = v_roster_id;
  elsif v_action_mode = 'PUBLISH' then
    if v_error_count > 0 then
      raise exception 'PUBLISH_BLOCKED';
    end if;
    update rosters set status = 'PUBLISHED' where id = v_roster_id;
  else
    raise exception 'BAD_INPUT: unknown action_mode %', v_action_mode;
  end if;

  if v_payload->'leave_upsert' is not null and jsonb_typeof(v_payload->'leave_upsert') = 'object' then
    insert into leaves (employee_id, date, type, source_change_id)
    values (
      v_payload->'leave_upsert'->>'employee_id',
      (v_payload->'leave_upsert'->>'date')::date,
      v_payload->'leave_upsert'->>'type',
      v_new_change_id
    )
    on conflict (employee_id, date) do update
      set type = excluded.type,
          source_change_id = excluded.source_change_id;
  end if;

  if v_payload->'leave_delete' is not null and jsonb_typeof(v_payload->'leave_delete') = 'object' then
    delete from leaves
    where employee_id = v_payload->'leave_delete'->>'employee_id'
      and date = (v_payload->'leave_delete'->>'date')::date;
  end if;

  if jsonb_array_length(coalesce(v_payload->'credits_cleared', '[]'::jsonb)) > 0 then
    update comp_off_credits c
    set used_date = null
    from jsonb_to_recordset(v_payload->'credits_cleared') as x(employee_id text, used_date text)
    where c.employee_id = x.employee_id and c.used_date = x.used_date::date;
  end if;

  if jsonb_array_length(coalesce(v_payload->'credits_earned', '[]'::jsonb)) > 0 then
    insert into comp_off_credits (id, employee_id, earned_date, expiry_date, used_date, reason, source_roster_id)
    select x.id, x.employee_id, x.earned_date::date, x.expiry_date::date, nullif(x.used_date, '')::date, x.reason, v_roster_id
    from jsonb_to_recordset(v_payload->'credits_earned')
      as x(id text, employee_id text, earned_date text, expiry_date text, used_date text, reason text)
    on conflict (employee_id, earned_date) do update
      set used_date = excluded.used_date;
  end if;

  if jsonb_array_length(coalesce(v_payload->'credits_used', '[]'::jsonb)) > 0 then
    update comp_off_credits c
    set used_date = x.used_date::date
    from jsonb_to_recordset(v_payload->'credits_used') as x(employee_id text, earned_date text, used_date text)
    where c.employee_id = x.employee_id and c.earned_date = x.earned_date::date;
  end if;

  insert into roster_versions (roster_id, version, reason, request_id, snapshot, error_count, warning_count, created_by)
  values (
    v_roster_id,
    v_latest_version + 1,
    coalesce(v_payload->>'reason', v_action_mode),
    v_request_id,
    v_payload->'snapshot',
    v_error_count,
    coalesce((v_payload->>'warning_count')::int, 0),
    coalesce(v_payload->>'actor', 'manager')
  );

  insert into roster_audit_log (roster_id, action, actor, before_summary, after_summary)
  values (
    v_roster_id,
    coalesce(v_payload->>'audit_action', v_action_mode),
    coalesce(v_payload->>'actor', 'manager'),
    v_payload->'before_summary',
    v_payload->'after_summary'
  );

  return jsonb_build_object(
    'roster_id', v_roster_id,
    'version', v_latest_version + 1,
    'change_id', v_new_change_id,
    'idempotent', false
  );
end;
$$;

revoke all on function rpc_generate_roster(jsonb) from public, anon, authenticated;
grant execute on function rpc_generate_roster(jsonb) to service_role;
revoke all on function rpc_apply_change(jsonb) from public, anon, authenticated;
grant execute on function rpc_apply_change(jsonb) to service_role;

-- ---------- Stale-roster trigger on master data edits ----------
create or replace function mark_draft_rosters_stale()
returns trigger
language plpgsql
security definer
as $$
begin
  update rosters
    set stale_since = coalesce(stale_since, now())
    where status = 'DRAFT';
  return null;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['pods','employees','brands','processes','assignments','holidays','leaves','settings'] loop
    execute format('drop trigger if exists trg_stale_%I on %I', t, t);
    execute format('create trigger trg_stale_%I after insert or update or delete on %I for each statement execute function mark_draft_rosters_stale()', t, t);
  end loop;
end;
$$;
