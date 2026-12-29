-- =====================================================================
-- STAGE 7 - AUTOMATIC DELETION
-- Run once, after 06-emails.sql. Works every hour by itself.
--   Account deleted:        everything is removed 7 days later.
--   No new booking within
--   2 weeks of last session: chats and summaries are removed 7 days later
--                            (21 days after the last session).
--   Upcoming booking:       nothing is removed.
-- =====================================================================

-- When will this client's chats and summaries be removed? Empty = not planned.
create function private.deletion_due(p_client_id uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case
    when c.deleted_at is not null then c.deleted_at + interval '7 days'
    when exists (select 1 from public.bookings b
                 where b.client_id = c.id and b.status = 'confirmed' and b.ends_at > now()) then null
    else (
      select greatest(
        coalesce((select max(b.ends_at) from public.bookings b
                   where b.client_id = c.id and b.status = 'confirmed'),
                 (select max(m.created_at) from public.messages m where m.client_id = c.id))
          + interval '21 days',
        -- Something written later, after the rest is gone, stays at least 7 days.
        x.oldest + interval '7 days')
      from (select min(t.created_at) as oldest from (
              select created_at from public.messages where client_id = c.id
              union all
              select created_at from public.summaries where client_id = c.id) t) x
      where x.oldest is not null)
    end
  from public.clients c where c.id = p_client_id;
$$;

create function private.run_deletions() returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_client   uuid;
  v_deleted  int := 0;
  v_inactive int := 0;
begin
  -- Deleted accounts: remove everything that is left.
  delete from public.clients where deleted_at <= now() - interval '7 days';
  get diagnostics v_deleted = row_count;

  -- Inactive clients: remove chats and summaries. The account and the number
  -- of used sessions stay.
  for v_client in
    select id from public.clients
     where deleted_at is null and private.deletion_due(id) <= now()
  loop
    -- Lock and check again, in case she is booking at this very moment.
    perform 1 from public.clients where id = v_client for update;
    if private.deletion_due(v_client) <= now() then
      delete from public.messages  where client_id = v_client and created_at <= now() - interval '7 days';
      delete from public.summaries where client_id = v_client and created_at <= now() - interval '7 days';
      v_inactive := v_inactive + 1;
    end if;
  end loop;

  delete from private.emails where state <> 'waiting' and created_at < now() - interval '30 days';
  return v_deleted || ' deleted accounts removed, ' || v_inactive || ' inactive chats removed';
end $$;

-- Client: when will my chats be removed?
create function public.my_deletion_date() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when private.is_active_client() then private.deletion_due(auth.uid()) end;
$$;

-- Advisor: planned removal dates.
create function public.admin_deletion_dates()
returns table (client_id uuid, remove_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select x.id, x.due
  from (select c.id, private.deletion_due(c.id) as due from public.clients c
        where private.is_admin()) x
  where x.due is not null;
$$;

revoke all on function private.deletion_due(uuid), private.run_deletions(),
  public.my_deletion_date(), public.admin_deletion_dates() from public, anon, authenticated;
grant execute on function public.my_deletion_date(), public.admin_deletion_dates() to authenticated;

-- The timer.
create extension if not exists pg_cron;
select cron.schedule('delete-old-data', '17 * * * *', 'select private.run_deletions()');
select cron.schedule('tidy-timer-log', '41 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
