-- Due for a tune-up (#438).
--
-- Office marks (contacted / booked / skip) for one due-list row. The list
-- itself is computed from jobs and the warranty register; this table only
-- records that the office already handled a row for the current cycle.
--
-- org_id is the company. Every other table in this schema uses that name
-- for the same organizations.id. Row level security is scoped to it:
-- owners and admins of that company can read and write; techs cannot;
-- another company cannot see or change these rows.
--
-- Not applied by the change that added this file. Apply it only after review.
-- Do not run it against production.

create table public.tune_up_marks (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  id          text not null,
  customer_id text,
  status      text not null,
  cycle_key   text not null,
  marked_at   timestamptz not null default now(),
  marked_by   uuid default auth.uid() references auth.users(id) on delete set null,
  primary key (org_id, id),
  constraint tune_up_marks_status_chk
    check (status in ('contacted', 'booked', 'skip')),
  constraint tune_up_marks_id_chk
    check (char_length(id) between 1 and 200),
  constraint tune_up_marks_cycle_chk
    check (char_length(cycle_key) between 1 and 300)
);

comment on table public.tune_up_marks is
  'Office-only tune-up list marks. org_id is the company. A mark hides that row until the cycle key changes.';

create index tune_up_marks_customer_idx on public.tune_up_marks (org_id, customer_id);

alter table public.tune_up_marks enable row level security;

create policy "office read tune-up marks" on public.tune_up_marks
  for select to authenticated
  using ((select public.my_role(org_id)) in ('owner', 'admin'));

create policy "office insert tune-up marks" on public.tune_up_marks
  for insert to authenticated
  with check ((select public.my_role(org_id)) in ('owner', 'admin'));

create policy "office update tune-up marks" on public.tune_up_marks
  for update to authenticated
  using ((select public.my_role(org_id)) in ('owner', 'admin'))
  with check ((select public.my_role(org_id)) in ('owner', 'admin'));

grant select, insert, update on public.tune_up_marks to authenticated;
revoke delete on public.tune_up_marks from anon, authenticated;
revoke all on public.tune_up_marks from anon;
