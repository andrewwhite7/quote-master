# Undo a Housecall Pro price book import

The owner can undo from the confirmation in Settings, or from Recent imports on that same Price book card after leaving the page. Recent imports lists only the signed-in owner's company. A run that changed nothing has no batch to undo.

Verify the owner's request and company independently. Ask the team to sync first and pause editing. Use the owner's authenticated database session with RLS enabled. The function takes the company from that session. It does not accept a company id. A different company's owner can call it and will change nothing.

Rows this batch inserted are soft-deleted when nobody has edited them since. Rows this batch updated get their previous name, description, price, and Housecall id back, when nobody has edited them since. Edited rows stay for manual review. Undo the newest batch first when several batches touched the same item.

```sql
select public.undo_hcp_pricebook('00000000-0000-0000-0000-000000000000');
-- Replace the example id with the batch UUID. Review the removed and restored counts.
```

Sync again after it returns. Quotes and templates that already copied an item keep that copy.
