import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'

const orgA = '10000000-0000-0000-0000-00000000000a'
const orgB = '10000000-0000-0000-0000-00000000000b'
const userA = '00000000-0000-0000-0000-00000000000a'
const userB = '00000000-0000-0000-0000-00000000000b'
const userT = '00000000-0000-0000-0000-00000000000c'
const rollerDraft = 'draft-11111111-1111-4111-8111-111111111111'
const springDraft = 'draft-22222222-2222-4222-8222-222222222222'

function draft(id: string, catalogId: string, price: number, itemName: string, variantId?: string) {
  return {
    id,
    template: {
      name: 'Fake draft',
      category: 'Hardware',
      options: [{
        id: 'opt-1',
        tier: 'Good',
        name: 'Option',
        items: [{ id: 'line-1', catalogId, ...(variantId ? { variantId } : {}), name: itemName, qty: 1, price }],
      }],
      addOnIds: [],
    },
    evidence: { note: 'From the fake price book', items: [], jobs: [] },
  }
}

it('keeps drafts off the live templates until an owner saves, and rejects a price that is not the catalog price', async () => {
  const db = new PGlite()
  const migration = readFileSync('supabase/migrations/20261216132447_template_drafts.sql', 'utf8')
    + readFileSync('supabase/migrations/20261216183000_template_draft_line_name.sql', 'utf8')
  await db.exec(`
    create role authenticated;
    create role anon;
    create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    insert into auth.users values ('${userA}'), ('${userB}'), ('${userT}');
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
    create table organizations(id uuid primary key);
    insert into organizations values ('${orgA}'), ('${orgB}');
    create table members(org_id uuid, user_id uuid, active boolean, role text, created_at timestamptz);
    insert into members values
      ('${orgA}', '${userA}', true, 'owner', now()),
      ('${orgB}', '${userB}', true, 'owner', now()),
      ('${orgA}', '${userT}', true, 'tech', now());
    create function public.my_role(uuid) returns text language sql as $$
      select role from public.members where org_id = $1 and user_id = auth.uid() and active
    $$;
    create table catalog_items (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      deleted boolean not null default false,
      primary key (org_id, id)
    );
    create table templates (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      position integer not null default 0,
      deleted boolean not null default false,
      primary key (org_id, id)
    );
    insert into catalog_items (org_id, id, data) values
      ('${orgA}', 'roller', jsonb_build_object(
        'id', 'roller', 'name', 'Fake Roller', 'category', 'Hardware',
        'description', 'Fake roller only',
        'price', to_jsonb(12.10::numeric), 'cost', to_jsonb(4.05::numeric)
      )),
      ('${orgA}', 'spring', jsonb_build_object(
        'id', 'spring', 'name', 'Fake Spring Standard', 'category', 'Springs',
        'price', to_jsonb(100::numeric)
      )),
      ('${orgA}', 'spr-var', jsonb_build_object(
        'id', 'spr-var', 'name', 'Standard Springs', 'category', 'Springs',
        'price', to_jsonb(799::numeric),
        'variants', jsonb_build_array(
          jsonb_build_object('id', 'pair', 'name', 'Pair', 'price', to_jsonb(799::numeric)),
          jsonb_build_object('id', 'single', 'name', 'Single', 'price', to_jsonb(699::numeric))
        )
      )),
      ('${orgB}', 'other', jsonb_build_object(
        'id', 'other', 'name', 'Other Company Item', 'category', 'Springs',
        'price', to_jsonb(9.99::numeric)
      ));
    ${migration}
    alter table catalog_items enable row level security;
    alter table catalog_items force row level security;
    alter table templates enable row level security;
    alter table templates force row level security;
    create policy read_cat on catalog_items for select to authenticated
      using (public.my_role(org_id) in ('owner', 'admin'));
    create policy read_tpl on templates for select to authenticated
      using (public.my_role(org_id) is not null);
    create policy add_tpl on templates for insert to authenticated
      with check (public.my_role(org_id) in ('owner', 'admin'));
    grant select on catalog_items to authenticated;
    grant select, insert on templates to authenticated;
    grant select on members to authenticated;
  `)

  async function asUser(id: string) {
    await db.exec(`set role authenticated; select set_config('test.uid', '${id}', false)`)
  }

  const bad = draft(rollerDraft, 'roller', 12.11, 'Fake Roller')
  await expect(db.query('select store_template_drafts($1, $2, $3)', [orgA, userA, JSON.stringify([bad])])).rejects.toThrow(/match a price book item/)
  expect((await db.query('select id from template_drafts')).rows).toHaveLength(0)
  expect((await db.query('select id from templates')).rows).toHaveLength(0)

  await expect(db.query('select store_template_drafts($1, $2, $3)', [
    orgA, userA, JSON.stringify([draft(rollerDraft, 'other', 9.99, 'Other Company Item')]),
  ])).rejects.toThrow(/match a price book item/)
  await expect(db.query('select store_template_drafts($1, $2, $3)', [
    orgA, userA, JSON.stringify([draft(rollerDraft, 'roller', 12.1, 'After-Hours Service')]),
  ])).rejects.toThrow(/match a price book item/)
  await expect(db.query('select store_template_drafts($1, $2, $3)', [
    orgA, userA, JSON.stringify([draft(rollerDraft, 'spr-var', 699, 'Standard Springs - Pair', 'single')]),
  ])).rejects.toThrow(/match a price book item/)

  const variantId = 'draft-33333333-3333-4333-8333-333333333333'
  const variant = await db.query<{ n: number }>('select store_template_drafts($1, $2, $3) n', [
    orgA, userA, JSON.stringify([draft(variantId, 'spr-var', 699, 'Standard Springs - Single', 'single')]),
  ])
  expect(variant.rows[0]!.n).toBe(1)
  const variantPrice = await db.query<{ price: string, name: string }>(`
    select (template->'options'->0->'items'->0->'price')::text as price,
           template->'options'->0->'items'->0->>'name' as name
    from template_drafts where id = '${variantId}'
  `)
  expect(variantPrice.rows[0]).toEqual({ price: '699', name: 'Standard Springs - Single' })
  await db.query(`delete from template_drafts where id = '${variantId}'`)

  const good = draft(rollerDraft, 'roller', 12.1, 'Fake Roller')
  const stored = await db.query<{ n: number }>('select store_template_drafts($1, $2, $3) n', [orgA, userA, JSON.stringify([good])])
  expect(stored.rows[0]!.n).toBe(1)
  const copied = await db.query<{ line: string, catalog: string, cost: string, ccost: string, name: string }>(`
    select (d.template->'options'->0->'items'->0->'price')::text as line,
           (c.data->'price')::text as catalog,
           (d.template->'options'->0->'items'->0->'cost')::text as cost,
           (c.data->'cost')::text as ccost,
           d.template->'options'->0->'items'->0->>'name' as name
    from template_drafts d
    join catalog_items c on c.org_id = d.org_id and c.id = 'roller'
  `)
  expect(copied.rows[0]).toEqual({
    line: copied.rows[0]!.catalog,
    catalog: copied.rows[0]!.catalog,
    cost: copied.rows[0]!.ccost,
    ccost: copied.rows[0]!.ccost,
    name: 'Fake Roller',
  })
  expect(copied.rows[0]!.catalog).toBe('12.10')
  expect(copied.rows[0]!.ccost).toBe('4.05')
  expect(copied.rows[0]!.line).toBe(copied.rows[0]!.catalog)
  expect((await db.query('select id from templates')).rows).toHaveLength(0)

  await asUser(userB)
  expect((await db.query('select id from template_drafts')).rows).toHaveLength(0)
  await expect(db.query('select save_template_draft($1, $2)', [rollerDraft, JSON.stringify(good.template)])).rejects.toThrow(/owners and admins|not found|permission/i)

  await db.exec('reset role')
  await asUser(userT)
  expect((await db.query('select id from template_drafts')).rows).toHaveLength(0)
  await expect(db.query('select discard_template_draft($1)', [rollerDraft])).rejects.toThrow(/owners and admins/)

  await db.exec('reset role')
  await asUser(userA)
  const saved = await db.query<{ saved: { templateId: string } }>('select save_template_draft($1, $2) saved', [rollerDraft, JSON.stringify({
    ...good.template,
    name: 'Fake saved roller',
    options: [{ ...good.template.options[0], items: [{ ...good.template.options[0]!.items[0], price: 12.1 }] }],
  })])
  const templateId = saved.rows[0]!.saved.templateId
  expect(templateId.startsWith('tpl-')).toBe(true)
  const live = await db.query<{ price: string, catalog: string, name: string }>(`
    select (t.data->'options'->0->'items'->0->'price')::text as price,
           (c.data->'price')::text as catalog,
           t.data->>'name' as name
    from templates t
    join catalog_items c on c.id = 'roller' and c.org_id = t.org_id
    where t.id = '${templateId}'
  `)
  expect(live.rows[0]).toEqual({ price: live.rows[0]!.catalog, catalog: live.rows[0]!.catalog, name: 'Fake saved roller' })
  expect(live.rows[0]!.price).toBe(live.rows[0]!.catalog)

  await db.exec('reset role')
  const second = await db.query('select store_template_drafts($1, $2, $3)', [
    orgA, userA, JSON.stringify([draft(springDraft, 'spring', 100, 'Fake Spring Standard')]),
  ])
  expect(second.rows).toHaveLength(1)
  await asUser(userA)
  const tampered = draft(springDraft, 'spring', 100.01, 'Fake Spring Standard')
  await expect(db.query('select save_template_draft($1, $2)', [springDraft, JSON.stringify(tampered.template)])).rejects.toThrow(/match a price book item/)
  expect((await db.query('select id from templates')).rows).toHaveLength(1)
  await db.query('select discard_template_draft($1)', [springDraft])
  const names = await db.query<{ name: string }>("select data->>'name' as name from templates")
  expect(names.rows.map(row => row.name)).toEqual(['Fake saved roller'])

  await db.exec('reset role')
  await asUser(userA)
  await expect(db.query('select save_template_draft($1, $2)', [rollerDraft, JSON.stringify({
    ...good.template,
    options: [{ ...good.template.options[0], items: [{ ...good.template.options[0]!.items[0], price: 13 }] }],
  })])).rejects.toThrow(/Draft not found/)

  await db.exec('reset role')
  await asUser(userB)
  await expect(db.query('select store_template_drafts($1, $2, $3)', [orgA, userA, '[]'])).rejects.toThrow(/permission denied/i)

  await db.exec('reset role')
  const firstSlot = await db.query<{ id: string | null }>('select take_template_draft_slot($1, $2, 1, 500, 1) id', [orgA, userA])
  expect(firstSlot.rows[0]!.id).toBeTruthy()
  const blocked = await db.query<{ id: string | null }>('select take_template_draft_slot($1, $2, 1, 500, 1) id', [orgA, userA])
  expect(blocked.rows[0]!.id).toBeNull()
  const otherCompany = await db.query<{ id: string | null }>('select take_template_draft_slot($1, $2, 1, 500, 1) id', [orgB, userB])
  expect(otherCompany.rows[0]!.id).toBeTruthy()
  const capped = await db.query<{ id: string | null }>('select take_template_draft_slot($1, $2, 8, 1, 1) id', [orgB, userB])
  expect(capped.rows[0]!.id).toBeNull()

  await asUser(userA)
  await expect(db.query('select take_template_draft_slot($1, $2, 8, 500, 1)', [orgA, userA])).rejects.toThrow(/permission denied/i)
})
