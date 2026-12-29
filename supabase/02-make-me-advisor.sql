-- =====================================================================
-- MAKE YOUR LOGIN THE ADVISOR
-- First create your user: Authentication > Users > Add user.
-- Then replace the email below with yours and click Run.
-- Do NOT upload this file to GitHub once your email is in it.
-- =====================================================================

insert into public.admins (user_id)
select id from auth.users where lower(email) = lower('YOUR-EMAIL@example.com')
on conflict do nothing;

-- You should see one row with your email. An empty result means the email
-- does not match the user you created.
select u.email as advisor from public.admins a join auth.users u on u.id = a.user_id;
