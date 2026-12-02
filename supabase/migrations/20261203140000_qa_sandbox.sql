-- Marks the QA test company. The QA sign-in route (server/routes/qa-login.ts)
-- only ever signs in the owner of a company with this flag, and refuses if
-- that person is on any other company. Set only by the server (the app's
-- users can't change it: there's no column grant for it and the app never
-- sends it).
alter table public.organizations add column qa_sandbox boolean not null default false;
revoke update (qa_sandbox) on public.organizations from authenticated;
