-- =====================================================================
-- SECURITY CHECK (run it after all the other numbered files)
-- Paste into the SQL Editor and click Run. Every row should say PASS.
-- It creates pretend clients, tries to break the rules, then undoes
-- everything. Your real data is not changed. You can run it any time.
-- =====================================================================

create or replace function pg_temp.security_check()
returns table (nr int, test text, result text)
language plpgsql as $check$
declare
  r     text[] := '{}';   -- test names
  ok    boolean[] := '{}';
  owner text := current_user;
  a     uuid := gen_random_uuid();
  b     uuid := gen_random_uuid();
  adv   uuid := gen_random_uuid();
  nob   uuid := gen_random_uuid();
  s     uuid[];
  bk    uuid;
  bk_b  uuid;
  n     int;
  t     timestamptz := date_trunc('hour', now()) + interval '3650 days';
  meta  jsonb := '{"nickname":"Test","confirmed_18":true,"agreed_terms":true,"agreed_advisor_access":true,"terms_version":"test"}';
begin
  begin  -- everything in this block is undone at the end
    -- ---------- prepare ----------
    insert into auth.users (id, email, raw_user_meta_data) values
      (a,   a   || '@example.com', meta),
      (b,   b   || '@example.com', meta),
      (adv, adv || '@example.com', '{}'),
      (nob, nob || '@example.com', meta - 'confirmed_18');
    insert into public.admins values (adv);
    update public.settings set free_session_limit = 20, chat_only_during_session = true, min_notice_minutes = 30;

    r := r || 'Sign-up with 18+ and consent creates a client'::text;
    ok := ok || exists (select 1 from public.clients where id = a);
    r := r || 'Sign-up without 18+ confirmation creates no client'::text;
    ok := ok || not exists (select 1 from public.clients where id = nob);
    r := r || 'Optional consent is off unless chosen'::text;
    ok := ok || (select not improvement_consent from public.clients where id = a);
    r := r || 'Row Level Security is on for every table'::text;
    ok := ok || not exists (select 1 from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
      where ns.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity);
    r := r || 'Live chat is switched on'::text;
    ok := ok || exists (select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages');

    -- ---------- advisor ----------
    perform set_config('request.jwt.claims', json_build_object('sub', adv, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    insert into public.slots (starts_at)
      select t + i * interval '30 minutes' from generate_series(0, 21) i;
    select array_agg(x.id order by x.starts_at) into s from public.slots x where x.starts_at >= t;
    r := r || 'Advisor can add 30-minute slots'::text;
    ok := ok || (cardinality(s) = 22);
    begin
      insert into public.slots (starts_at) values (t + interval '10 minutes');
      ok := ok || false;
    exception when exclusion_violation then ok := ok || true; end;
    r := r || 'Overlapping slots are refused'::text;
    insert into public.messages (client_id, sender, body) values (b, 'advisor', 'hello B');

    -- ---------- client A ----------
    perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
    bk := public.book_slot(s[1], 'Europe/London');
    r := r || 'Client can book a free slot'::text;
    ok := ok || exists (select 1 from public.bookings where id = bk and client_timezone = 'Europe/London');
    r := r || 'A booked slot is no longer offered'::text;
    ok := ok || not exists (select 1 from public.available_slots() x where x.id = s[1]);
    begin
      insert into public.messages (client_id, sender, body) values (a, 'client', 'too early');
      ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot write outside session time'::text;

    -- ---------- client B tries things she must not do ----------
    perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
    begin
      perform public.book_slot(s[1]); ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'The same slot cannot be booked twice'::text;
    r := r || 'Client cannot see other clients'::text;
    ok := ok || ((select count(*) from public.clients) = 1);
    r := r || 'Client cannot see other bookings'::text;
    ok := ok || ((select count(*) from public.bookings) = 0);
    begin
      perform public.cancel_booking(bk); ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'Client cannot cancel another client''s booking'::text;
    begin
      insert into public.messages (client_id, sender, body) values (a, 'client', 'x');
      ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot write in another chat'::text;
    begin
      insert into public.messages (client_id, sender, body) values (b, 'advisor', 'x');
      ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot pretend to be the advisor'::text;
    begin
      delete from public.messages; ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot delete chat messages'::text;
    begin
      insert into public.bookings (client_id, starts_at, ends_at) values (b, now(), now());
      ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot bypass the booking rules'::text;
    begin
      update public.clients set blocked_at = null; ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot edit protected account fields'::text;
    begin
      perform 1 from public.admins; ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Client cannot read the advisor list'::text;
    r := r || 'Client cannot open the advisor''s client list'::text;
    ok := ok || not exists (select 1 from public.admin_clients());
    begin
      perform public.admin_set_blocked(a, true); ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'Client cannot block anyone'::text;

    -- ---------- chat during a session ----------
    perform set_config('role', owner, true);
    insert into public.bookings (client_id, starts_at, ends_at)
      values (b, now() - interval '10 minutes', now() + interval '20 minutes') returning id into bk_b;
    perform set_config('role', 'authenticated', true);
    insert into public.messages (client_id, sender, body) values (b, 'client', 'hello from B');
    r := r || 'Client can write during her session'::text;
    ok := ok || ((select count(*) from public.messages) = 2);

    perform set_config('role', owner, true);
    insert into public.bookings (client_id, starts_at, ends_at)
      values (b, now() - interval '2 days', now() - interval '2 days' + interval '30 minutes');
    perform set_config('role', 'authenticated', true);
    r := r || 'Attended session counts, missed session does not'::text;
    ok := ok || ((select used from public.my_sessions()) = 1);

    perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
    r := r || 'Client cannot read another chat'::text;
    ok := ok || ((select count(*) from public.messages) = 0);

    -- ---------- free limit ----------
    for i in 2..20 loop perform public.book_slot(s[i]); end loop;
    begin
      perform public.book_slot(s[21]); ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'Booking stops after 20 sessions'::text;
    perform public.cancel_booking(bk);
    select remaining into n from public.my_sessions();
    r := r || 'A cancelled booking gives the session back'::text;
    ok := ok || (n = 1);
    r := r || 'A cancelled slot is offered again'::text;
    ok := ok || exists (select 1 from public.available_slots() x where x.id = s[1]);

    -- ---------- advisor reads and writes ----------
    perform set_config('request.jwt.claims', json_build_object('sub', adv, 'role', 'authenticated')::text, true);
    r := r || 'Advisor can see clients, bookings and chats'::text;
    ok := ok || (exists (select 1 from public.admin_clients() x where x.id = a and x.sessions_used = 19)
                 and exists (select 1 from public.messages where client_id = b and sender = 'client'));
    insert into public.summaries (booking_id, client_id, main_topic, discussed, next_step)
      values (bk_b, b, 'topic', 'notes', 'next');
    r := r || 'Advisor can write a summary'::text;
    ok := ok || exists (select 1 from public.summaries where booking_id = bk_b);
    begin
      delete from public.slots where id = s[2]; ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'A booked slot cannot be removed by accident'::text;

    perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
    r := r || 'Client cannot see the advisor''s summaries'::text;
    ok := ok || ((select count(*) from public.summaries) = 0);

    -- ---------- blocking ----------
    perform set_config('request.jwt.claims', json_build_object('sub', adv, 'role', 'authenticated')::text, true);
    perform public.admin_set_blocked(b, true);
    perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
    begin
      insert into public.messages (client_id, sender, body) values (b, 'client', 'x');
      ok := ok || false;
    exception when insufficient_privilege then ok := ok || true; end;
    r := r || 'Blocked client cannot write'::text;
    begin
      perform public.book_slot(s[22]); ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'Blocked client cannot book'::text;
    perform public.delete_my_account();
    perform set_config('role', owner, true);
    begin
      insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), b || '@example.com', meta);
      ok := ok || false;
    exception when raise_exception then ok := ok || true; end;
    r := r || 'Blocked email cannot sign up again'::text;

    -- ---------- account deletion ----------
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
    perform public.delete_my_account();
    r := r || 'Deleted client loses access immediately'::text;
    ok := ok || ((select count(*) from public.bookings) = 0);
    perform set_config('role', owner, true);
    r := r || 'Deleting an account removes the login and upcoming bookings'::text;
    ok := ok || (not exists (select 1 from auth.users where id = a)
                 and not exists (select 1 from public.bookings where client_id = a and status = 'confirmed')
                 and exists (select 1 from public.clients where id = a and deleted_at is not null));
    r := r || 'Chats are kept for the 7-day waiting period'::text;
    ok := ok || exists (select 1 from public.messages where client_id = b);

    -- ---------- visitor who is not logged in ----------
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
    n := 0;
    begin perform 1 from public.clients;            n := n + 1; exception when insufficient_privilege then null; end;
    begin perform 1 from public.bookings;           n := n + 1; exception when insufficient_privilege then null; end;
    begin perform 1 from public.messages;           n := n + 1; exception when insufficient_privilege then null; end;
    begin perform 1 from public.summaries;          n := n + 1; exception when insufficient_privilege then null; end;
    begin perform 1 from public.available_slots();  n := n + 1; exception when insufficient_privilege then null; end;
    r := r || 'Visitors who are not logged in see nothing'::text;
    ok := ok || (n = 0);

    raise exception 'undo' using errcode = 'P9999';
  exception when sqlstate 'P9999' then null;  -- all pretend data is gone now
  end;

  return query
    select x.i::int, r[x.i], case when ok[x.i] then 'PASS' else 'FAIL' end
    from generate_series(1, greatest(cardinality(r), cardinality(ok))) as x(i);
end $check$;

select * from pg_temp.security_check();
