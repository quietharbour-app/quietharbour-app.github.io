-- =====================================================================
-- STAGE 6 - EMAIL QUEUE
-- Run once, after 05-summary-headings.sql.
-- The database keeps a list of emails to send. Google Apps Script asks for
-- that list every 5 minutes, sends the emails and reports back.
-- Apps Script proves who it is with a secret token. Only a fingerprint
-- (hash) of the token is stored here, and the token opens nothing else.
-- =====================================================================

create table private.email_connection (
  id         int primary key default 1 check (id = 1),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  last_seen  timestamptz
);
alter table private.email_connection enable row level security;  -- no rules = nobody

-- No email addresses are kept here. They are looked up when sending.
create table private.emails (
  id         bigint generated always as identity primary key,
  booking_id uuid not null references public.bookings (id) on delete cascade,
  kind       text not null check (kind in ('client_confirmed', 'client_reminder', 'client_cancelled',
                                           'advisor_booked', 'advisor_cancelled')),
  due_at     timestamptz not null default now(),
  state      text not null default 'waiting' check (state in ('waiting', 'sent', 'skipped')),
  attempts   int not null default 0,
  claimed_at timestamptz,
  sent_at    timestamptz,
  created_at timestamptz not null default now(),
  unique (booking_id, kind)
);
alter table private.emails enable row level security;  -- no rules = nobody
create index emails_waiting on private.emails (due_at) where state = 'waiting';

create function private.queue_emails() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'confirmed' and new.starts_at > now() then
      insert into private.emails (booking_id, kind) values
        (new.id, 'client_confirmed'), (new.id, 'advisor_booked');
      -- Due 12 minutes before, and the check runs every 5 minutes, so it
      -- arrives about 10 minutes before. Not needed for last-minute bookings.
      if new.starts_at > now() + interval '20 minutes' then
        insert into private.emails (booking_id, kind, due_at)
        values (new.id, 'client_reminder', new.starts_at - interval '12 minutes');
      end if;
    end if;
  elsif old.status = 'confirmed' and new.status = 'cancelled' then
    update private.emails set state = 'skipped' where booking_id = new.id and state = 'waiting';
    if new.cancelled_by = 'advisor' then
      insert into private.emails (booking_id, kind) values (new.id, 'client_cancelled');
    elsif exists (select 1 from private.emails
                  where booking_id = new.id and kind = 'advisor_booked' and state = 'sent') then
      insert into private.emails (booking_id, kind) values (new.id, 'advisor_cancelled');
    end if;
  end if;
  return new;
end $$;

create trigger queue_emails after insert or update of status on public.bookings
  for each row execute function private.queue_emails();

create function private.check_email_token(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.email_connection set last_seen = now()
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  if not found then
    raise exception 'Not connected';
  end if;
end $$;

-- Apps Script: give me the emails that are due (at most 20).
create function public.email_claim(p_token text)
returns table (id bigint, kind text, recipient text, nickname text,
               starts_at timestamptz, ends_at timestamptz, timezone text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.check_email_token(p_token);

  -- Too late to be useful, or tried 3 times already.
  update private.emails e set state = 'skipped'
    from public.bookings b
   where b.id = e.booking_id and e.state = 'waiting'
     and ((e.kind in ('client_confirmed', 'client_reminder') and b.starts_at <= now())
          or (e.attempts >= 3 and e.claimed_at < now() - interval '10 minutes'));

  return query
  with picked as (
    select e.id from private.emails e
     where e.state = 'waiting' and e.due_at <= now() and e.attempts < 3
       and (e.claimed_at is null or e.claimed_at < now() - interval '10 minutes')
     order by e.due_at limit 20 for update skip locked
  ), claimed as (
    update private.emails e set claimed_at = now(), attempts = e.attempts + 1
      from picked where e.id = picked.id
    returning e.id, e.kind, e.booking_id
  )
  select c.id, c.kind,
         case when c.kind like 'advisor%'
              then (select u.email::text from public.admins a join auth.users u on u.id = a.user_id
                     order by u.created_at limit 1)
              else (select u.email::text from auth.users u where u.id = b.client_id) end,
         cl.nickname, b.starts_at, b.ends_at, b.client_timezone
  from claimed c
  join public.bookings b on b.id = c.booking_id
  join public.clients cl on cl.id = b.client_id;
end $$;

-- Apps Script: these were sent.
create function public.email_done(p_token text, p_ids bigint[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.check_email_token(p_token);
  update private.emails set state = 'sent', sent_at = now()
   where id = any (p_ids) and state = 'waiting';
end $$;

revoke all on private.emails, private.email_connection from public, anon, authenticated;
revoke all on function private.queue_emails(), private.check_email_token(text),
  public.email_claim(text), public.email_done(text, bigint[]) from public, anon, authenticated;
grant usage on schema public to anon;
grant execute on function public.email_claim(text), public.email_done(text, bigint[]) to anon;
