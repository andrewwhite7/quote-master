-- #223. Only populated books participate so first sign-in can still seed.
-- Keep local IDs, costs and any price a company already set. Use sync tombstones for
-- retirement. Existing quotes and their line snapshots are never rewritten.
do $$
declare
  item jsonb;
  aliases text[];
  blank jsonb;
begin
  for item in select * from (values
    ('{"id":"hw-roll-add","category":"Rollers","name":"Rollers - Good","customerName":"Nylon rollers","description":"Basic nylon rollers, 5-inch stem.","price":299,"variants":[{"id":"add-on","name":"Add-On","price":299},{"id":"standalone","name":"Standalone","price":399}]}'::jsonb),
    ('{"id":"hw-roll-better","category":"Rollers","name":"Rollers - Better","customerName":"Upgraded capped nylon rollers","description":"Capped nylon rollers, 7-inch stem, 20,000 cycles.","price":399,"variants":[{"id":"add-on","name":"Add-On","price":399},{"id":"standalone","name":"Standalone","price":499}],"warranty":"Lifetime warranty on rollers","warrantyMonths":null}'::jsonb),
    ('{"id":"hw-roll-best","category":"Rollers","name":"Rollers - Best","customerName":"Precision-bearing rollers","description":"Precision-bearing rollers, 7-inch stem, 100,000 cycles.","price":499,"variants":[{"id":"add-on","name":"Add-On","price":499},{"id":"standalone","name":"Standalone","price":599}],"warranty":"Lifetime warranty on rollers","warrantyMonths":null}'::jsonb),
    ('{"id":"hw-hinge","category":"Hardware","name":"Hinge Set Installed","description":"Door hinges replaced and torqued.","price":349}'::jsonb),
    ('{"id":"hw-quiet","category":"Hardware","name":"Quiet Hinge Kit Installed","description":"Quiet hinge kit installed to reduce door noise.","price":399}'::jsonb),
    ('{"id":"hw-orb","category":"Hardware","name":"Opener Reinforcement Bracket Installed","description":"Bracket added to reinforce the top panel at the opener.","price":149}'::jsonb),
    ('{"id":"hw-bb-single","category":"Hardware","name":"Bottom Bracket Replacement Single","description":"One bottom bracket replaced.","price":149}'::jsonb),
    ('{"id":"hw-tb","category":"Hardware","name":"Top Bracket Replacement Single","description":"One top bracket replaced.","price":49}'::jsonb),
    ('{"id":"hw-end","category":"Hardware","name":"HD Flanged End Bearing Plates","description":"Heavy-duty end bearing plates installed.","price":149}'::jsonb),
    ('{"id":"hw-center","category":"Hardware","name":"Sealed Center Bearing","description":"Sealed center bearing installed.","price":79}'::jsonb)
  ) as defaults(data) loop
    -- #121 shipped separate left/right singles. Keep both when present,
    -- without also inserting a third generic single. Ignore punctuation.
    aliases := array[regexp_replace(lower(item->>'name'), '[^a-z0-9]', '', 'g')]
      || case item->>'id'
        when 'hw-roll-add' then array['rollersaddon','premiumrollerreplacementaddon','rollersetreplacement']
        when 'hw-orb' then array['openerreinforcementbracketorbinstalled']
        when 'hw-bb-single' then array['bottombracketreplacementsingleleft','bottombracketreplacementsingleright']
        when 'hw-end' then array['heavydutyflangedendbearingplatespair','hdflangedendbearingplatespair','heavydutyflangedendbearingplates']
        when 'hw-center' then array['centerbearingreplacement']
        else array[]::text[]
      end;

    -- Priced defaults only go to books that already carry the #121/#123
    -- priced rows (a priced row with one of those ids). Every other book gets
    -- the same structure unpriced and flagged starter: no invented prices.
    -- An existing price above 0 is never overwritten.
    blank := item || '{"price":0,"starter":true}'::jsonb
      || case when item ? 'variants'
           then '{"variants":[{"id":"add-on","name":"Add-On","price":0},{"id":"standalone","name":"Standalone","price":0}]}'::jsonb
           else '{}'::jsonb end;

    with ts as (
      select distinct org_id from public.catalog_items
      where not deleted
        and id in ('hw-roll-add','hw-orb','hw-bb-l','hw-bb-r','hw-tb')
        and coalesce((data->>'price')::numeric, 0) > 0
        and coalesce((data->>'starter')::boolean, false) = false
    ), matches as (
      select org_id, id, data from public.catalog_items
      where not deleted and (
        id = item->>'id'
        or regexp_replace(lower(data->>'name'), '[^a-z0-9]', '', 'g') = any(aliases)
      )
    ), mrows as (
      select m.org_id, m.id, m.data,
        coalesce((m.data->>'price')::numeric, 0) as p,
        coalesce((m.data->>'starter')::boolean, false) as st,
        exists (select 1 from ts where ts.org_id = m.org_id) as priced
      from matches m
    ), moves as (
      select org_id, id,
        case
          when (item->>'category' = 'Rollers' and (data->>'category' is distinct from 'Rollers' or data->>'name' <> item->>'name'))
            or (id = 'st-bearings' and p = 0) then
            case
              -- A price the company already set stays, with variants built from it.
              when p > 0 and not st then
                (data || item || jsonb_build_object('id', id, 'price', p)
                  || case when item ? 'variants' then jsonb_build_object('variants', jsonb_build_array(
                       jsonb_build_object('id', 'add-on', 'name', 'Add-On', 'price', p),
                       jsonb_build_object('id', 'standalone', 'name', 'Standalone', 'price', p + 100))) else '{}'::jsonb end)
                - 'starter'
              when priced then (data || item || jsonb_build_object('id', id)) - 'starter'
              else data || blank || jsonb_build_object('id', id)
            end
          else data || jsonb_build_object('category', item->>'category')
        end as updated
      from mrows
    ), moved as (
      update public.catalog_items c set data = m.updated
      from moves m where c.org_id = m.org_id and c.id = m.id and c.data <> m.updated
    )
    insert into public.catalog_items (org_id, id, data, position)
    select c.org_id, item->>'id',
      case when exists (select 1 from ts where ts.org_id = c.org_id) then item else blank end,
      max(c.position) + 1
    from public.catalog_items c
    where not exists (select 1 from matches m where m.org_id = c.org_id)
    group by c.org_id
    on conflict (org_id, id) do nothing;
  end loop;

  update public.catalog_items set data = data || '{"category":"Hardware"}'
  where not deleted and data->>'category' = 'Rollers & Hardware'
    and id in ('st-hinges','st-bracket','st-weatherseal');

  -- Relink the seeded door upgrade to the actual Good ID, including manual IDs.
  with good as (
    select distinct on (org_id) org_id, id from public.catalog_items
    where not deleted and data->>'category' = 'Rollers' and data->>'name' = 'Rollers - Good'
    order by org_id, id
  )
  update public.templates t set data = jsonb_set(t.data, '{addOnIds}', jsonb_build_array(g.id))
  from good g where t.org_id = g.org_id and not t.deleted and t.id = 'tpl-doors'
    and t.data->'addOnIds' = '["rollers"]'::jsonb;

  update public.catalog_items set deleted = true
  where not deleted and data->>'category' = 'Doors'
    and lower(btrim(data->>'name')) = 'roller set installed'
    and data->'price' = '149'::jsonb;
end $$;
