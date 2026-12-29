-- =====================================================================
-- STAGE 5 - SUMMARY HEADINGS
-- Run once, after 04-notice-and-chat-status.sql.
-- Splits the summary into: Main topic, What we discussed, Next step.
-- =====================================================================

alter table public.summaries rename column body to discussed;
alter table public.summaries
  add column main_topic text not null default '' check (char_length(main_topic) <= 200),
  add column next_step  text not null default '' check (char_length(next_step) <= 4000);

grant insert (main_topic, next_step), update (main_topic, next_step)
  on public.summaries to authenticated;
