-- Signed agreement PDFs and email history.

-- More event types: quote emailed, agreement PDF created/sent, team notified.
alter table public.quote_events drop constraint quote_events_type_check;
alter table public.quote_events add constraint quote_events_type_check
  check (type in ('sent', 'viewed', 'approved', 'emailed', 'agreement', 'notified'));

-- Private bucket for signed agreements: <org id>/<quote id>.pdf
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agreements', 'agreements', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

-- Team members can read their own company's agreements. Only the server writes.
create policy "members read their agreements" on storage.objects
  for select to authenticated
  using (bucket_id = 'agreements' and public.my_role(((storage.foldername(name))[1])::uuid) is not null);
