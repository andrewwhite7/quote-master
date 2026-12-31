# Undo a Housecall Pro customer import

The owner can undo the most recent customer import in Settings → Import from Housecall Pro. Confirm **Undo this import**. The same control is on the Customers card after leaving the page. The target is the newest customers `import` row in `hcp_import_log`. If that batch already has an `undo` row, Undo is refused and an older batch is not offered.

Undo removes only customers from that batch who have not been edited (`created_at = updated_at`) and who are not linked to a quote, job, invoice, equipment record, photo, or warranty. Edited or linked customers stay, and Settings lists them. Matches from the import keep their original data and are never tagged with the new batch.

Each undo is written to `hcp_import_log` with the batch id, removed count, and skipped rows. The soft-delete sets `updated_at` so devices pull it. The customers `touch` trigger also sets `updated_at` on every update. Insert does not fire that trigger, so an untouched import still has `created_at = updated_at`.

If the in-app undo is unavailable, an authorized operator can still run the same rules in SQL. Verify the owner's request and company independently. Ask the team to sync first and pause editing. Use the owner's authenticated database session with RLS enabled. Bind the verified company UUID as $1 and batch UUID as $2. Review the affected IDs inside a transaction before committing. Roll back if the count or company is unexpected.

```sql
begin;
update public.customers c set deleted = true
where c.org_id = $1 and public.my_role(c.org_id) = 'owner'
  and c.hcp_batch_id = $2 and not c.deleted
  and c.created_at = c.updated_at
  and not exists (
    select from public.quotes where org_id = c.org_id and data->>'customerId' = c.id
    union all select from public.jobs where org_id = c.org_id and data->>'customerId' = c.id
    union all select from public.invoices where org_id = c.org_id and data->>'customerId' = c.id
    union all select from public.equipment where org_id = c.org_id and data->>'customerId' = c.id
    union all select from public.photos where org_id = c.org_id and data->>'customerId' = c.id
    union all select from public.warranties where org_id = c.org_id and data->>'customerId' = c.id
  )
returning c.id;
-- Review the returned IDs, then issue COMMIT or ROLLBACK.
```

The in-app path is `select public.undo_hcp_customers('<batch uuid>');`. Sync again after it returns.
