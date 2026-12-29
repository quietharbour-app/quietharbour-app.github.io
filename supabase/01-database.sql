-- =====================================================================
-- STAGE 1 - DATABASE AND SECURITY RULES
-- Paste this whole file into Supabase > SQL Editor and click Run.
-- Run it ONCE on a new, empty project.
-- There are no secrets in this file, so it is safe to keep in GitHub.
-- =====================================================================

begin;

-- "private" holds helper functions that the website cannot call directly.
create schema private;


-- ---------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------

-- Settings you may want to change later (always exactly one row).
create table public.settings (
  id                        int primary key default 1 check (id = 1),
  free_session_limit        int not null default 20 check (free_session_limit >= 0),
  -- true  = clients can only write during their booked session
  -- false = clients can write at any time
  chat_only_during_session  boolean not null default true,
  chat_opens_minutes_before int not null default 5 check (chat_opens_minutes_before between 0 and 120),
  chat_closes_minutes_after int not null default 5 check (chat_closes_minutes_after between 0 and 120)
);
insert into public.settings default values;

-- The advisor (you).
create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- One row per client. The email is NOT stored here; it stays in
-- Supabase's own login system.
-- There is deliberately no link to auth.users: when a client deletes her
-- account the login disappears at once, while chats wait 7 more days.
create table public.clients (
  id                       uuid primary key,
  nickname                 text not null check (char_length(btrim(nickname)) between 2 and 30),
  confirmed_18_at          timestamptz not null,
  agreed_terms_at          timestamptz not null,
  agreed_advisor_access_at timestamptz not null,  -- advisor reads chats, keeps summaries
  terms_version            text not null,
  improvement_consent      boolean not null default false,  -- optional consent
  improvement_consent_at   timestamptz,
  blocked_at               timestamptz,
  deleted_at               timestamptz,
  created_at               timestamptz not null default now()
);

-- Your available times. Every slot is 30 minutes and slots cannot overlap.
create table public.slots (
  id         uuid primary key default gen_random_uuid(),
  starts_at  timestamptz not null,
  ends_at    timestamptz not null,
  created_at timestamptz not null default now(),
  check (ends_at = starts_at + interval '30 minutes'),
  constraint slots_no_overlap exclude using gist (tstzrange(starts_at, ends_at) with &&)
);

create table public.bookings (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.clients (id) on delete cascade,
  slot_id         uuid references public.slots (id) on delete set null,
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  client_timezone text not null default 'UTC',
  status          text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  cancelled_by    text check (cancelled_by in ('client', 'advisor', 'system')),
  cancelled_at    timestamptz,
  attended_at     timestamptz,  -- set when the client writes during the session
  created_at      timestamptz not null default now(),
  unique (id, client_id)
);
-- The database itself refuses to book the same slot twice.
create unique index bookings_one_per_slot on public.bookings (slot_id) where status = 'confirmed';
create index bookings_by_client on public.bookings (client_id, starts_at);

create table public.messages (
  id         bigint generated always as identity primary key,
  client_id  uuid not null references public.clients (id) on delete cascade,
  sender     text not null check (sender in ('client', 'advisor')),
  body       text not null check (char_length(btrim(body)) > 0 and char_length(body) <= 4000),
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index messages_by_client on public.messages (client_id, id);

-- Your private session summaries. Clients cannot see them.
create table public.summaries (
  booking_id uuid primary key,
  client_id  uuid not null,
  body       text not null check (char_length(btrim(body)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (booking_id, client_id) references public.bookings (id, client_id) on delete cascade
);
create index summaries_by_client on public.summaries (client_id);

-- Stops a blocked person signing up again with the same email.
-- Only a scrambled fingerprint of the email is stored.
create table private.blocked_emails (
  email_hash text primary key,
  created_at timestamptz not null default now()
);


-- ---------------------------------------------------------------------
-- 2. HELPER FUNCTIONS (used by the security rules)
-- ---------------------------------------------------------------------

create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

create function private.is_active_client() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.clients
    where id = auth.uid() and blocked_at is null and deleted_at is null
  );
$$;

-- May the logged-in client write in the chat right now?
create function private.chat_is_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_active_client() and exists (
    select 1 from public.settings s
    where not s.chat_only_during_session
       or exists (
         select 1 from public.bookings b
         where b.client_id = auth.uid()
           and b.status = 'confirmed'
           and now() >= b.starts_at - make_interval(mins => s.chat_opens_minutes_before)
           and now() <  b.ends_at   + make_interval(mins => s.chat_closes_minutes_after)
       )
  );
$$;

-- Free sessions used: booked sessions that are upcoming, running or attended.
-- Cancelled sessions and missed sessions are not counted. A session is
-- "missed" when the client wrote nothing during it.
create function private.sessions_used(p_client_id uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int
  from public.bookings b, public.settings s
  where b.client_id = p_client_id
    and b.status = 'confirmed'
    and (b.attended_at is not null
         or b.ends_at + make_interval(mins => s.chat_closes_minutes_after) > now());
$$;

create function private.email_fingerprint(p_email text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(lower(btrim(p_email)), 'UTF8')), 'hex');
$$;


-- ---------------------------------------------------------------------
-- 3. AUTOMATIC ACTIONS (triggers)
-- ---------------------------------------------------------------------

-- New login created: make the client row, but only if she confirmed 18+
-- and accepted the required points. Without them the login can do nothing.
create function private.on_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  if exists (select 1 from private.blocked_emails
             where email_hash = private.email_fingerprint(new.email)) then
    raise exception 'This email cannot be used to sign up.';
  end if;

  if m ->> 'confirmed_18' = 'true'
     and m ->> 'agreed_terms' = 'true'
     and m ->> 'agreed_advisor_access' = 'true'
     and coalesce(m ->> 'nickname', '') <> '' then
    insert into public.clients
      (id, nickname, confirmed_18_at, agreed_terms_at, agreed_advisor_access_at,
       terms_version, improvement_consent, improvement_consent_at)
    values
      (new.id, btrim(m ->> 'nickname'), now(), now(), now(),
       coalesce(m ->> 'terms_version', 'unknown'),
       coalesce(m ->> 'improvement_consent' = 'true', false),
       case when m ->> 'improvement_consent' = 'true' then now() end);
  end if;
  return new;
end $$;

create trigger on_user_created after insert on auth.users
  for each row execute function private.on_user_created();

-- Login deleted: hide the nickname, cancel upcoming sessions and start the
-- 7-day countdown. (Stage 7 adds the job that removes the chats.)
create function private.on_user_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.clients
     set deleted_at = now(), nickname = 'Deleted client'
   where id = old.id and deleted_at is null;
  update public.bookings
     set status = 'cancelled', cancelled_by = 'client', cancelled_at = now()
   where client_id = old.id and status = 'confirmed' and starts_at > now();
  return old;
end $$;

create trigger on_user_deleted after delete on auth.users
  for each row execute function private.on_user_deleted();

-- Every slot lasts exactly 30 minutes.
create function private.set_slot_end() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.ends_at := new.starts_at + interval '30 minutes';
  return new;
end $$;

create trigger set_slot_end before insert or update on public.slots
  for each row execute function private.set_slot_end();

-- A slot with an upcoming booking must be cancelled before it is removed.
create function private.protect_booked_slot() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.bookings
             where slot_id = old.id and status = 'confirmed' and ends_at > now()) then
    raise exception 'This time is booked. Cancel the booking first.';
  end if;
  return old;
end $$;

create trigger protect_booked_slot before delete on public.slots
  for each row execute function private.protect_booked_slot();

-- The client's first message during a session marks it as attended.
create function private.mark_attended() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.sender = 'client' then
    update public.bookings b set attended_at = now()
      from public.settings s
     where b.client_id = new.client_id
       and b.status = 'confirmed'
       and b.attended_at is null
       and now() >= b.starts_at - make_interval(mins => s.chat_opens_minutes_before)
       and now() <  b.ends_at   + make_interval(mins => s.chat_closes_minutes_after);
  end if;
  return new;
end $$;

create trigger mark_attended after insert on public.messages
  for each row execute function private.mark_attended();

create function private.touch_summary() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger touch_summary before update on public.summaries
  for each row execute function private.touch_summary();


-- ---------------------------------------------------------------------
-- 4. ACTIONS THE WEBSITE CAN ASK FOR
-- ---------------------------------------------------------------------

-- Client: free upcoming times. Never reveals who booked the others.
create function public.available_slots()
returns table (id uuid, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.starts_at, s.ends_at
  from public.slots s
  where private.is_active_client()
    and s.starts_at > now()
    and not exists (select 1 from public.bookings b
                    where b.slot_id = s.id and b.status = 'confirmed')
  order by s.starts_at;
$$;

-- Client: free sessions. Cancelled and missed sessions are not counted.
create function public.my_sessions()
returns table (total int, used int, remaining int)
language sql stable security definer set search_path = '' as $$
  select s.free_session_limit, c.n, greatest(s.free_session_limit - c.n, 0)
  from public.settings s, (select private.sessions_used(auth.uid()) as n) c
  where private.is_active_client();
$$;

-- Client: may I write in the chat now?
create function public.my_chat_is_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.chat_is_open();
$$;

-- Client: book a time.
create function public.book_slot(p_slot_id uuid, p_timezone text default 'UTC')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_slot  public.slots%rowtype;
  v_limit int;
  v_used  int;
  v_id    uuid;
begin
  -- Locking her row stops two quick clicks from passing the limit.
  perform 1 from public.clients
    where id = auth.uid() and blocked_at is null and deleted_at is null
    for update;
  if not found then
    raise exception 'You cannot book with this account.';
  end if;

  select free_session_limit into v_limit from public.settings;
  v_used := private.sessions_used(auth.uid());
  if v_used >= v_limit then
    raise exception 'You have used all your free sessions.';
  end if;

  select * into v_slot from public.slots where id = p_slot_id for share;
  if not found or v_slot.starts_at <= now() then
    raise exception 'This time is no longer available.';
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

-- Client or advisor: cancel a session that has not started yet.
create function public.cancel_booking(p_booking_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_admin boolean := private.is_admin();
begin
  update public.bookings
     set status = 'cancelled',
         cancelled_by = case when v_admin then 'advisor' else 'client' end,
         cancelled_at = now()
   where id = p_booking_id
     and status = 'confirmed'
     and starts_at > now()
     and (v_admin or (client_id = auth.uid() and private.is_active_client()));
  if not found then
    raise exception 'This booking cannot be cancelled.';
  end if;
end $$;

-- Client: switch the optional consent on or off.
create function public.set_improvement_consent(p_value boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.clients
     set improvement_consent = coalesce(p_value, false),
         improvement_consent_at = case when p_value then now() end
   where id = auth.uid() and deleted_at is null;
end $$;

-- Client: delete my account. The login goes at once; see on_user_deleted.
create function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_admin() then
    raise exception 'The advisor account cannot be deleted here.';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

-- Either side: mark the other person's messages as read.
create function public.mark_messages_read(p_client_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_admin() then
    update public.messages set read_at = now()
     where client_id = p_client_id and sender = 'client' and read_at is null;
  elsif p_client_id = auth.uid() and private.is_active_client() then
    update public.messages set read_at = now()
     where client_id = p_client_id and sender = 'advisor' and read_at is null;
  end if;
end $$;

-- Advisor: am I the advisor? (Tells the website which page to show.)
create function public.am_i_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin();
$$;

-- Advisor: client list with email and session counts.
create function public.admin_clients()
returns table (id uuid, nickname text, email text, created_at timestamptz,
               blocked_at timestamptz, deleted_at timestamptz,
               improvement_consent boolean, sessions_used int,
               last_session_at timestamptz, next_session_at timestamptz,
               unread_messages int)
language sql stable security definer set search_path = '' as $$
  select c.id, c.nickname, u.email::text, c.created_at, c.blocked_at, c.deleted_at,
         c.improvement_consent,
         private.sessions_used(c.id),
         (select max(b.starts_at) from public.bookings b
           where b.client_id = c.id and b.status = 'confirmed' and b.ends_at <= now()),
         (select min(b.starts_at) from public.bookings b
           where b.client_id = c.id and b.status = 'confirmed' and b.ends_at > now()),
         (select count(*)::int from public.messages m
           where m.client_id = c.id and m.sender = 'client' and m.read_at is null)
  from public.clients c
  left join auth.users u on u.id = c.id
  where private.is_admin()
  order by c.created_at desc;
$$;

-- Advisor: block or unblock. Blocking cancels upcoming sessions.
create function public.admin_set_blocked(p_client_id uuid, p_blocked boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_email text;
begin
  if not private.is_admin() then
    raise exception 'Only the advisor can do this.';
  end if;
  select email into v_email from auth.users where id = p_client_id;

  if p_blocked then
    update public.clients set blocked_at = coalesce(blocked_at, now()) where id = p_client_id;
    update public.bookings
       set status = 'cancelled', cancelled_by = 'advisor', cancelled_at = now()
     where client_id = p_client_id and status = 'confirmed' and starts_at > now();
    if v_email is not null then
      insert into private.blocked_emails (email_hash)
      values (private.email_fingerprint(v_email)) on conflict do nothing;
    end if;
  else
    update public.clients set blocked_at = null where id = p_client_id;
    delete from private.blocked_emails where email_hash = private.email_fingerprint(v_email);
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 5. ROW LEVEL SECURITY: who can see which rows
-- ---------------------------------------------------------------------

alter table public.settings       enable row level security;
alter table public.admins         enable row level security;  -- no rules = nobody
alter table public.clients        enable row level security;
alter table public.slots          enable row level security;
alter table public.bookings       enable row level security;
alter table public.messages       enable row level security;
alter table public.summaries      enable row level security;
alter table private.blocked_emails enable row level security;  -- no rules = nobody

create policy "advisor reads settings" on public.settings
  for select to authenticated using ((select private.is_admin()));
create policy "advisor changes settings" on public.settings
  for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

create policy "client sees own row, advisor sees all" on public.clients
  for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));

create policy "advisor reads slots" on public.slots
  for select to authenticated using ((select private.is_admin()));
create policy "advisor adds future slots" on public.slots
  for insert to authenticated
  with check ((select private.is_admin()) and starts_at > now());
create policy "advisor removes slots" on public.slots
  for delete to authenticated using ((select private.is_admin()));

create policy "client sees own bookings, advisor sees all" on public.bookings
  for select to authenticated
  using ((client_id = (select auth.uid()) and (select private.is_active_client()))
         or (select private.is_admin()));

create policy "client reads own chat, advisor reads all" on public.messages
  for select to authenticated
  using ((client_id = (select auth.uid()) and (select private.is_active_client()))
         or (select private.is_admin()));
create policy "client writes in own chat when open" on public.messages
  for insert to authenticated
  with check (sender = 'client' and client_id = (select auth.uid())
              and (select private.chat_is_open()));
create policy "advisor writes to existing clients" on public.messages
  for insert to authenticated
  with check (sender = 'advisor' and (select private.is_admin())
              and exists (select 1 from public.clients c
                          where c.id = client_id and c.deleted_at is null));

create policy "advisor reads summaries" on public.summaries
  for select to authenticated using ((select private.is_admin()));
create policy "advisor writes summaries" on public.summaries
  for insert to authenticated with check ((select private.is_admin()));
create policy "advisor edits summaries" on public.summaries
  for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));


-- ---------------------------------------------------------------------
-- 6. PERMISSIONS: start from nothing, then allow only what is needed
-- Visitors who are not logged in ("anon") get no access at all.
-- ---------------------------------------------------------------------

revoke all on all tables    in schema public, private from public, anon, authenticated;
revoke all on all functions in schema public, private from public, anon, authenticated;

grant usage on schema public  to authenticated;
grant usage on schema private to authenticated;
grant execute on function private.is_admin(), private.is_active_client(),
                          private.chat_is_open() to authenticated;

grant select on public.settings, public.clients, public.slots,
                public.bookings, public.messages, public.summaries to authenticated;
grant update (free_session_limit, chat_only_during_session,
              chat_opens_minutes_before, chat_closes_minutes_after)
                                         on public.settings  to authenticated;
grant insert (starts_at)                 on public.slots     to authenticated;
grant delete                             on public.slots     to authenticated;
grant insert (client_id, sender, body)   on public.messages  to authenticated;
grant insert (booking_id, client_id, body), update (body)
                                         on public.summaries to authenticated;

grant execute on function
  public.available_slots(), public.my_sessions(), public.my_chat_is_open(),
  public.book_slot(uuid, text), public.cancel_booking(uuid),
  public.set_improvement_consent(boolean), public.delete_my_account(),
  public.mark_messages_read(uuid), public.am_i_admin(),
  public.admin_clients(), public.admin_set_blocked(uuid, boolean)
to authenticated;

-- Live chat: send new messages to the browser (the rules above still apply).
alter publication supabase_realtime add table public.messages;

commit;

select 'Stage 1 database created' as result;
