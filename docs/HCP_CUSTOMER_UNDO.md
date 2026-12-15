# Undo a Housecall Pro customer import

The owner can copy the batch ID from the confirmation in Settings. After leaving the page, an authorized operator can recover it by grouping the company's customers by non-null `hcp_batch_id` and creation time. A run with zero additions has nothing to undo.

Verify the owner's request and company independently. Ask the team to sync first and pause editing. Use the owner's authenticated database session with RLS enabled. Bind the verified company UUID as $1 and batch UUID as $2. Review the affected IDs inside a transaction before committing. Roll back if the count or company is unexpected.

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

Sync again after commit. Edited or linked customers remain for manual review. Matches keep their original batch and data.
