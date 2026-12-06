-- Company logos, shown in the app and on the customer's quote, invoice and
-- pay pages (redesign phase 3).
--
-- Public read: the customer pages and emails show the logo to people with no
-- account, the same as the business name already on them. Path:
-- <org id>/logo-<random>.<ext>, a new name per upload so no browser or
-- CDN keeps showing an old logo. Only owners/admins of that company can
-- upload, replace or remove it. No SVG (a file that can carry script);
-- the app resizes uploads to a PNG/WebP of at most 512px before sending.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('logos', 'logos', true, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "members list company logos" on storage.objects
  for select to authenticated
  using (bucket_id = 'logos' and public.my_role(((storage.foldername(name))[1])::uuid) is not null);
create policy "owners admins upload company logos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'logos' and public.my_role(((storage.foldername(name))[1])::uuid) in ('owner', 'admin'));
create policy "owners admins replace company logos" on storage.objects
  for update to authenticated
  using (bucket_id = 'logos' and public.my_role(((storage.foldername(name))[1])::uuid) in ('owner', 'admin'));
create policy "owners admins remove company logos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'logos' and public.my_role(((storage.foldername(name))[1])::uuid) in ('owner', 'admin'));
