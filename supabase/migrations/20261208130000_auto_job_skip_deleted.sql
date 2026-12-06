-- Soft-deleted quotes must not gain a job.
--
-- auto_job_for_approval() (latest body: 20261206180000) inserts or revives
-- j_<quote id> for any row whose data.approval is an object and that has no
-- active job. It never looked at quotes.deleted. The backfill UPDATEs in
-- 20261206120000 and 20261206130000 therefore create that job for a signed
-- quote that was already soft-deleted.
--
-- Signature, language, security definer, and search_path match that latest
-- definition. create or replace keeps the function's existing execute grants.

create or replace function public.auto_job_for_approval()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  approval jsonb;
  chosen jsonb;
  extras jsonb;
  items jsonb;
  option_label text;
  job_data jsonb;
begin
  -- A soft-deleted quote is not an approval. Do not insert a job, and do not
  -- take the conflict path that revives a cancelled or soft-deleted one.
  if new.deleted then return new; end if;

  if jsonb_typeof(new.data -> 'approval') <> 'object' then return new; end if;
  if exists (
    select 1 from public.jobs
    where org_id = new.org_id and not deleted and status <> 'cancelled' and data ->> 'quoteId' = new.id
  ) then return new; end if;

  approval := new.data -> 'approval';
  select value into chosen
  from jsonb_array_elements(coalesce(new.data -> 'options', '[]'::jsonb)) value
  where value ->> 'id' = approval ->> 'optionId'
  limit 1;
  if chosen is null then return new; end if;

  select coalesce(jsonb_agg(
    (extra - 'selected') || jsonb_build_object(
      'id', coalesce(nullif(extra ->> 'id', ''), gen_random_uuid()::text),
      'qty', 1
    )
  ), '[]'::jsonb) into extras
  from jsonb_array_elements(coalesce(new.data -> 'addOns', '[]'::jsonb)) extra
  where coalesce(approval -> 'addOnIds', '[]'::jsonb) ? (extra ->> 'id');

  items := coalesce(chosen -> 'items', '[]'::jsonb) || extras;
  option_label := concat_ws(' · ', nullif(chosen ->> 'tier', ''), nullif(chosen ->> 'name', ''));
  job_data := jsonb_strip_nulls(jsonb_build_object(
    'id', 'j_' || new.id,
    'createdAt', clock_timestamp(),
    'updatedAt', clock_timestamp(),
    'status', 'scheduled',
    'customer', coalesce(new.data -> 'customer', '{}'::jsonb),
    'customerId', new.data ->> 'customerId',
    'serviceAddress', coalesce(new.data -> 'customer' ->> 'address', ''),
    'description', concat_ws(': ', nullif(new.data ->> 'title', ''), nullif(option_label, '')),
    'items', items,
    'scheduledDate', '',
    'arrivalWindow', '',
    'assigneeId', '',
    'assigneeName', '',
    'quoteId', new.id,
    'equipmentId', new.data ->> 'equipmentId'
  ));

  insert into public.jobs (org_id, id, data, deleted, created_by, updated_by)
  values (new.org_id, 'j_' || new.id, job_data, false, coalesce(new.updated_by, new.created_by), coalesce(new.updated_by, new.created_by))
  on conflict on constraint jobs_pkey do update
    set data = excluded.data, deleted = false, updated_by = excluded.updated_by
    where jobs.deleted or jobs.status = 'cancelled';
  return new;
end
$$;

-- Soft-delete only the backfill's untouched jobs for quotes that are still
-- deleted. This is not a hard delete. A row is changed only when all of the
-- following hold, so anything a person has used is left alone:
--   * same org, id is exactly j_ || quote.id, quoteId points at that quote
--   * the quote is soft-deleted and still has an approval object (the
--     backfill only updated those, and only they made this trigger insert)
--   * the job is not already deleted
--   * still the initial scheduled row the trigger writes: status scheduled,
--     no date, no arrival window, no assignee, no invoice id on the job
--   * no edit after insert: updated_at is still created_at (touch_row bumps
--     it on every update) and rev is still 0 (check_rev bumps it on every
--     update after 20261208100000)
--   * no invoice row for this job, including a soft-deleted invoice
--   * no payment on such an invoice (payment object, non-empty payments,
--     partial/paid status) and no Stripe event for that invoice
--   * no photo row for this job, including a soft-deleted photo
-- Running it again matches nothing, because the rows are already deleted.

update public.jobs as job
set deleted = true
from public.quotes as quote
where quote.org_id = job.org_id
  and quote.deleted
  and job.id = 'j_' || quote.id
  and job.data ->> 'quoteId' = quote.id
  and jsonb_typeof(quote.data -> 'approval') = 'object'
  and not job.deleted
  and job.status = 'scheduled'
  and coalesce(job.data ->> 'scheduledDate', '') = ''
  and coalesce(job.data ->> 'arrivalWindow', '') = ''
  and coalesce(job.data ->> 'assigneeId', '') = ''
  and coalesce(job.data ->> 'assigneeName', '') = ''
  and coalesce(job.data ->> 'invoiceId', '') = ''
  and job.updated_at = job.created_at
  and job.rev = 0
  and not exists (
    select 1 from public.invoices as invoice
    where invoice.org_id = job.org_id
      and (invoice.job_id = job.id or invoice.data ->> 'jobId' = job.id)
  )
  and not exists (
    select 1 from public.invoices as invoice
    where invoice.org_id = job.org_id
      and (invoice.job_id = job.id or invoice.data ->> 'jobId' = job.id)
      and (
        invoice.status in ('partial', 'paid')
        or jsonb_typeof(invoice.data -> 'payment') = 'object'
        or (
          jsonb_typeof(invoice.data -> 'payments') = 'array'
          and jsonb_array_length(invoice.data -> 'payments') > 0
        )
      )
  )
  and not exists (
    select 1 from public.stripe_events as event
    join public.invoices as invoice
      on invoice.org_id = job.org_id
     and invoice.id = event.invoice_id
     and (event.org_id is null or event.org_id = job.org_id)
    where invoice.job_id = job.id
       or invoice.data ->> 'jobId' = job.id
  )
  and not exists (
    select 1 from public.photos as photo
    where photo.org_id = job.org_id
      and photo.job_id = job.id
  );
