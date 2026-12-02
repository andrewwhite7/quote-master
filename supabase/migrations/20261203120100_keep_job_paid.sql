-- A job whose invoice is paid stays Paid, even if a device that hadn't heard
-- about the payment (e.g. paid online by card) uploads its older copy.
create function public.keep_job_paid()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(new.data ->> 'status', '') not in ('paid')
     and new.data ? 'invoiceId'
     and exists (
       select 1 from public.invoices i
       where i.org_id = new.org_id and i.id = new.data ->> 'invoiceId'
         and not i.deleted and i.data ->> 'status' = 'paid'
     ) then
    new.data := jsonb_set(new.data, '{status}', '"paid"');
  end if;
  return new;
end
$$;
create trigger a_keep_job_paid before update on public.jobs
  for each row execute function public.keep_job_paid();
