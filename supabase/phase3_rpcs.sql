-- =====================================================================
-- Incremental Phase 3 SQL patch for an already-seeded Supabase DB.
-- Run this in Supabase SQL Editor if you already ran Phase 2 schema.sql.
-- =====================================================================

alter table leaves add column if not exists source_change_id uuid;

alter table rosters drop constraint if exists rosters_status_check;
alter table rosters add constraint rosters_status_check check (status in ('DRAFT', 'PUBLISHED', 'ARCHIVED'));

alter table roster_changes add column if not exists request_id text;
do $$ begin
  alter table leaves
    add constraint leaves_source_change_fk foreign key (source_change_id) references roster_changes(id) on delete set null;
exception when duplicate_object then null; end $$;

alter table roster_versions add column if not exists request_id text;
create unique index if not exists idx_roster_versions_req
  on roster_versions(roster_id, request_id) where request_id is not null;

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
  if exists (select 1 from rosters where month = v_month and status = 'PUBLISHED') then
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
