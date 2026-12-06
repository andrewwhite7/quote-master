-- QA sandbox mail is recorded as skipped or redirected, not as emailed or notified.
alter table public.quote_events drop constraint quote_events_type_check;
alter table public.quote_events add constraint quote_events_type_check
  check (type in ('sent', 'viewed', 'approved', 'declined', 'emailed', 'agreement', 'notified', 'skipped', 'redirected'));
