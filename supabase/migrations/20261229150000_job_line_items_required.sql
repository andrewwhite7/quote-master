-- Issue #553 follow-up. A scheduled diagnostic with no line items could be
-- invoiced. The $0 invoice was labeled Paid with no payment, and an invoice
-- number was issued. This migration refuses a new invoice, and a new move
-- into invoiced/paid, when the job (or the invoice) has no named line item.
-- A $0 named line is allowed for warranty and free work. Existing invoices
-- and jobs already invoiced or paid can still be updated so they keep
-- syncing. Completing a job with no items is still allowed.
--
-- These gates are AFTER triggers. Sync writes with INSERT ... ON CONFLICT
-- DO UPDATE, and PostgreSQL fires BEFORE INSERT before conflict checking
-- with TG_OP = INSERT. An AFTER INSERT is skipped when the row already
-- exists, and AFTER UPDATE then sees the real OLD row, so editing notes
-- on an existing empty invoiced/paid job or invoice still syncs.
--
-- Apply on the dev project first. Do not apply this to production from a
-- coding session. This file is not applied by the coding agent.

create or replace function public.job_has_line_items(p_data jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select exists (
    select 1
    from jsonb_array_elements(
      case
        when jsonb_typeof(p_data -> 'items') = 'array' then p_data -> 'items'
        else '[]'::jsonb
      end
    ) as item(value)
    where coalesce(nullif(btrim(item.value ->> 'name'), ''), '') <> ''
  );
$$;

create or replace function public.require_job_line_items_to_invoice()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  billed text[] := array['invoiced', 'paid'];
  new_status text := coalesce(new.data ->> 'status', '');
  old_status text := case when tg_op = 'UPDATE' then coalesce(old.data ->> 'status', '') else '' end;
begin
  if new.deleted then
    return new;
  end if;
  if new_status = any (billed)
     and (tg_op = 'INSERT' or not (old_status = any (billed)))
     and not public.job_has_line_items(new.data) then
    raise exception 'Add at least one line item before invoicing this job'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists require_job_line_items_to_invoice on public.jobs;
create trigger require_job_line_items_to_invoice
  after insert or update on public.jobs
  for each row execute function public.require_job_line_items_to_invoice();

create or replace function public.require_invoice_line_items()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  job jsonb;
begin
  if new.deleted then
    return new;
  end if;
  if not public.job_has_line_items(new.data) then
    raise exception 'Add at least one line item before invoicing this job'
      using errcode = '23514';
  end if;
  select j.data into job
  from public.jobs j
  where j.org_id = new.org_id
    and j.id = coalesce(new.data ->> 'jobId', '')
    and not j.deleted;
  if job is not null and not public.job_has_line_items(job) then
    raise exception 'Add at least one line item before invoicing this job'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists require_invoice_line_items on public.invoices;
create trigger require_invoice_line_items
  after insert on public.invoices
  for each row execute function public.require_invoice_line_items();

revoke execute on function public.job_has_line_items(jsonb) from public, anon;
grant execute on function public.job_has_line_items(jsonb) to authenticated;
