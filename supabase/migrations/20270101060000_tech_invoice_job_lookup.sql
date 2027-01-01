-- Techs cannot select public.jobs. Job reads go through tech_job_rows, so the
-- raw row (including costs) stays office-only. The invoice policies added in
-- 20270101040000 looked up the job with EXISTS on public.jobs, and that lookup
-- runs as the tech, so row security hid the job and the invoice stayed invisible.
-- This lookup is security definer and returns only whether this tech may open
-- that job's invoice. Forward-only. Dev first. Not production.

create or replace function public.tech_may_read_job_invoice(p_org_id uuid, p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.my_role(p_org_id) = 'tech'
    and coalesce(p_job_id, '') <> ''
    and exists (
      select 1
      from public.jobs j
      where j.org_id = p_org_id
        and j.id = p_job_id
        and not j.deleted
        and public.tech_may_access_job(j.data)
    );
$$;

revoke all on function public.tech_may_read_job_invoice(uuid, text) from public, anon;
grant execute on function public.tech_may_read_job_invoice(uuid, text) to authenticated;

drop policy if exists "techs read job invoices" on public.invoices;
create policy "techs read job invoices" on public.invoices
  for select to authenticated
  using (public.tech_may_read_job_invoice(org_id, data ->> 'jobId'));

drop policy if exists "techs edit job invoices" on public.invoices;
create policy "techs edit job invoices" on public.invoices
  for update to authenticated
  using (public.tech_may_read_job_invoice(org_id, data ->> 'jobId'))
  with check (public.tech_may_read_job_invoice(org_id, data ->> 'jobId'));
