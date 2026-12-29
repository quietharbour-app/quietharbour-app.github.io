-- =====================================================================
-- STAGE 4 - BOOKING NOTICE AND CHAT STATUS
-- Run once, after 01-database.sql.
-- =====================================================================

-- How many minutes before the start a session can still be booked.
alter table public.settings
  add column min_notice_minutes int not null default 30
  check (min_notice_minutes between 0 and 10080);
grant update (min_notice_minutes) on public.settings to authenticated;

create or replace function public.available_slots()
returns table (id uuid, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.starts_at, s.ends_at
  from public.slots s, public.settings c
  where private.is_active_client()
    and s.starts_at >= now() + make_interval(mins => c.min_notice_minutes)
    and s.starts_at > now()
    and not exists (select 1 from public.bookings b
                    where b.slot_id = s.id and b.status = 'confirmed')
  order by s.starts_at;
$$;

create or replace function public.book_slot(p_slot_id uuid, p_timezone text default 'UTC')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_slot   public.slots%rowtype;
  v_limit  int;
  v_notice int;
  v_used   int;
  v_id     uuid;
begin
  -- Locking her row stops two quick clicks from passing the limit.
  perform 1 from public.clients
    where id = auth.uid() and blocked_at is null and deleted_at is null
    for update;
  if not found then
    raise exception 'You cannot book with this account.';
  end if;

  select free_session_limit, min_notice_minutes into v_limit, v_notice from public.settings;
  v_used := private.sessions_used(auth.uid());
  if v_used >= v_limit then
    raise exception 'You have used all your free sessions.';
  end if;

  select * into v_slot from public.slots where id = p_slot_id for share;
  if not found or v_slot.starts_at <= now() then
    raise exception 'This time is no longer available.';
  end if;
  if v_slot.starts_at < now() + make_interval(mins => v_notice) then
    raise exception 'This time starts too soon. Please choose a later one.';
  end if;

  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    p_timezone := 'UTC';
  end if;

  insert into public.bookings (client_id, slot_id, starts_at, ends_at, client_timezone)
  values (auth.uid(), v_slot.id, v_slot.starts_at, v_slot.ends_at, p_timezone)
  returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'This time was just taken. Please choose another.';
end $$;

-- Client: is my chat open, and when does it open or close?
-- server_now lets the page count correctly even if the device clock is wrong.
create function public.my_chat_status()
returns table (is_open boolean, opens_at timestamptz, closes_at timestamptz,
               starts_at timestamptz, ends_at timestamptz, server_now timestamptz)
language sql stable security definer set search_path = '' as $$
  select private.chat_is_open(),
         n.starts_at - make_interval(mins => s.chat_opens_minutes_before),
         n.ends_at   + make_interval(mins => s.chat_closes_minutes_after),
         n.starts_at, n.ends_at, now()
  from public.settings s
  left join lateral (
    select b.starts_at, b.ends_at from public.bookings b
    where b.client_id = auth.uid() and b.status = 'confirmed'
      and b.ends_at + make_interval(mins => s.chat_closes_minutes_after) > now()
    order by b.starts_at limit 1
  ) n on true
  where private.is_active_client();
$$;
revoke all on function public.my_chat_status() from public, anon;
grant execute on function public.my_chat_status() to authenticated;
