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
--   - hw-roll-add is also skipped for any company that already has a non-deleted
--     item whose name matches both 'roller' and 'add.?on' (any case, so "Add-On",
--     "Add On", "AddOn" and any dash character all match). True Safe
--     added its rollers add-on by hand as "Premium Roller Replacement - Add-On"
--     ($299), which the exact-name check above would not match, so without this
--     it would get a second $299 rollers add-on.
-- Names and prices are the ones from #119. Costs are left blank on all five items
-- until Andrew sets them.

insert into public.catalog_items (org_id, id, data, position)
select
  o.id,
  i.item ->> 'id',
  i.item,
  coalesce((select max(c.position) from public.catalog_items c where c.org_id = o.id), 0) + i.ord
from public.organizations o
cross join (values
  (1, '{"id":"hw-orb","category":"Repairs","name":"Opener Reinforcement Bracket (ORB) - Installed","price":149}'::jsonb),
  (2, '{"id":"hw-bb-l","category":"Repairs","name":"Bottom Bracket Replacement - Single, Left","price":149}'::jsonb),
  (3, '{"id":"hw-bb-r","category":"Repairs","name":"Bottom Bracket Replacement - Single, Right","price":149}'::jsonb),
  (4, '{"id":"hw-tb","category":"Repairs","name":"Top Bracket Replacement - Single","price":49}'::jsonb),
  (5, '{"id":"hw-roll-add","category":"Repairs","name":"Rollers - Add-On","description":"Set of rollers replaced during this visit.","price":299}'::jsonb)
) as i(ord, item)
where exists (select 1 from public.catalog_items c where c.org_id = o.id)
  and not exists (
    select 1 from public.catalog_items c
    where c.org_id = o.id
      and not c.deleted
      and lower(btrim(c.data ->> 'name')) = lower(btrim(i.item ->> 'name'))
  )
  and (
    i.item ->> 'id' <> 'hw-roll-add'
    or not exists (
      select 1 from public.catalog_items c
      where c.org_id = o.id
        and not c.deleted
        and lower(c.data ->> 'name') ~ 'roller'
        and lower(c.data ->> 'name') ~ 'add.?on'
    )
  )
on conflict (org_id, id) do nothing;
