-- =====================================================================
-- Incremental Phase 4 SQL patch for an already-seeded Supabase DB.
-- Adds: active flags, fixed_weekly_off, stale_since + automatic stale trigger.
-- =====================================================================

alter table pods add column if not exists active boolean not null default true;
alter table employees add column if not exists active boolean not null default true;
alter table employees add column if not exists fixed_weekly_off smallint check (fixed_weekly_off between 0 and 6);
alter table brands add column if not exists active boolean not null default true;
alter table processes add column if not exists active boolean not null default true;
alter table rosters add column if not exists stale_since timestamptz;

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
