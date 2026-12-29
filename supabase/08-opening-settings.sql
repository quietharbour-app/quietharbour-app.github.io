-- =====================================================================
-- STAGE 8 - SETTINGS FOR REAL USE
-- You can run this again any time after changing a number.
-- =====================================================================
update public.settings set
  free_session_limit        = 20,    -- free sessions per client
  min_notice_minutes        = 30,    -- book at least this long before the start
  chat_only_during_session  = true,  -- false = clients can write at any time
  chat_opens_minutes_before = 120,   -- chat opens this long before the start (120 is the most)
  chat_closes_minutes_after = 5      -- chat closes this long after the end
where id = 1;

select * from public.settings;
