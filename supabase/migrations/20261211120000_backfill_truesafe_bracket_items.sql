-- Issue #121. The bracket / ORB / rollers items from #119 (#113) carry True Safe
-- pricing. #119 only changed the built-in seed, so companies that already exist
-- never got them. This adds them to every existing pricebook, and the seed in
-- app/utils/seed.ts no longer carries them, so new companies do not inherit
-- True Safe prices.
--
-- Safe to run more than once:
--   - a company that already has an item with the same name (any case, not
--     deleted) is skipped, so a price the company set itself is never touched;
--   - an id clash does nothing;
--   - a company with no pricebook rows at all is skipped, so the app still
--     seeds it on first sign-in (a row here would stop that).
-- Names, prices and costs are the ones from #119. Rollers has no cost yet.

insert into public.catalog_items (org_id, id, data, position)
select
  o.id,
  i.item ->> 'id',
  i.item,
  coalesce((select max(c.position) from public.catalog_items c where c.org_id = o.id), 0) + i.ord
from public.organizations o
cross join (values
  (1, '{"id":"hw-orb","category":"Repairs","name":"Opener Reinforcement Bracket (ORB) - Installed","price":149,"cost":19}'::jsonb),
  (2, '{"id":"hw-bb-l","category":"Repairs","name":"Bottom Bracket Replacement - Single, Left","price":149,"cost":15}'::jsonb),
  (3, '{"id":"hw-bb-r","category":"Repairs","name":"Bottom Bracket Replacement - Single, Right","price":149,"cost":15}'::jsonb),
  (4, '{"id":"hw-tb","category":"Repairs","name":"Top Bracket Replacement - Single","price":49,"cost":10}'::jsonb),
  (5, '{"id":"hw-roll-add","category":"Repairs","name":"Rollers - Add-On","description":"Set of rollers replaced during this visit.","price":299}'::jsonb)
) as i(ord, item)
where exists (select 1 from public.catalog_items c where c.org_id = o.id)
  and not exists (
    select 1 from public.catalog_items c
    where c.org_id = o.id
      and not c.deleted
      and lower(btrim(c.data ->> 'name')) = lower(btrim(i.item ->> 'name'))
  )
on conflict (org_id, id) do nothing;
