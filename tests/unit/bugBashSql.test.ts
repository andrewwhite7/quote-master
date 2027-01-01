// Customer delete/identity rules and warranty edit checks on a scratch Postgres.
// Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const org = '11111111-1111-4111-8111-111111111111'
const owner = '33333333-3333-4333-8333-333333333333'
const tech = '22222222-2222-4222-8222-222222222222'
const migration = readFileSync('supabase/migrations/20270101010000_bug_bash_customer_warranty_roles.sql', 'utf8')
  + readFileSync('supabase/migrations/20270101020000_bug_bash_warranty_guard_roles.sql', 'utf8')
  + readFileSync('supabase/migrations/20270101030000_bug_bash_review_fixes.sql', 'utf8')

let db: PGlite

async function asUser(userId: string) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${userId}', false)`)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    create schema auth;
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create table public.members (
      org_id uuid not null, user_id uuid not null, role text not null, active boolean not null default true,
      primary key (org_id, user_id)
    );
    insert into public.members values
      ('${org}', '${owner}', 'owner', true),
      ('${org}', '${tech}', 'tech', true);
    create or replace function public.my_role(org uuid) returns text
    language sql stable as $$
      select role from public.members where org_id = $1 and user_id = auth.uid() and active
    $$;
    create table public.customers (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create table public.warranties (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create table public.catalog_items (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create or replace function public.warranty_months_from_text(p_text text)
    returns jsonb language sql immutable as $$ select null::jsonb $$;
    grant usage on schema public, auth to authenticated;
    grant select on public.members to authenticated;
    grant select, insert, update on public.customers, public.warranties, public.catalog_items to authenticated;
    grant execute on function public.my_role(uuid) to authenticated;
    grant execute on function auth.uid() to authenticated;
  `)
  await db.exec(migration)
  await db.exec(`grant execute on function public.warranty_resolve_term(uuid, jsonb, text, jsonb, text) to current_user, authenticated`)
  await db.exec(`
    alter table public.customers enable row level security;
    alter table public.warranties enable row level security;
    create policy "members edit customers" on public.customers
      for update to authenticated
      using (public.my_role(org_id) is not null)
      with check (public.my_role(org_id) is not null);
    create policy "members add customers" on public.customers
      for insert to authenticated with check (public.my_role(org_id) is not null);
    create policy "members read customers" on public.customers
      for select to authenticated using (public.my_role(org_id) is not null);
    create policy "owners admins edit warranties" on public.warranties
      for update to authenticated
      using (public.my_role(org_id) in ('owner', 'admin'))
      with check (public.my_role(org_id) in ('owner', 'admin'));
    create policy "owners admins add warranties" on public.warranties
      for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
  `)
}, 30000)

afterAll(async () => { await db.close() })

it('refuses a blank customer and lets a tech edit but not delete (#618, #620)', async () => {
  await asUser(owner)
  await db.exec(`set role authenticated`)
  await expect(db.exec(`
    insert into public.customers (org_id, id, data)
    values ('${org}', 'blank', '{"name":"","phone":"","email":"","address":""}'::jsonb)
  `)).rejects.toThrow(/name, phone, or email/)

  await db.exec(`
    insert into public.customers (org_id, id, data)
    values ('${org}', 'c1', '{"name":"Pat Homeowner","phone":"469-555-0100","email":"","address":""}'::jsonb)
  `)
  await db.exec(`reset role`)

  await asUser(tech)
  await db.exec(`set role authenticated`)
  await db.exec(`
    update public.customers
    set data = '{"name":"Pat Homeowner","phone":"469-555-0100","email":"pat@example.com","address":""}'::jsonb
    where org_id = '${org}' and id = 'c1'
  `)
  await expect(db.exec(`
    update public.customers set deleted = true where org_id = '${org}' and id = 'c1'
  `)).rejects.toThrow(/owner or admin/)
  await db.exec(`reset role`)

  const still = await db.query<{ deleted: boolean }>(`select deleted from public.customers where id = 'c1'`)
  expect(still.rows[0]!.deleted).toBe(false)

  await asUser(owner)
  await db.exec(`set role authenticated`)
  await db.exec(`update public.customers set deleted = true where org_id = '${org}' and id = 'c1'`)
  await db.exec(`reset role`)
  const gone = await db.query<{ deleted: boolean }>(`select deleted from public.customers where id = 'c1'`)
  expect(gone.rows[0]!.deleted).toBe(true)
})

it('refuses a warranty with a blank part, blank start, or negative term (#619)', async () => {
  await asUser(owner)
  await db.exec(`set role authenticated`)
  const base = {
    startDate: '2026-12-04',
    components: [{ key: 'springs', category: 'springs', label: 'Springs', termMonths: 24, lifetime: false, expiresAt: '2028-12-04', coverage: 'covered' }],
  }
  await expect(db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-blank-part', '${JSON.stringify({ ...base, components: [{ ...base.components[0], label: '' }] })}'::jsonb)
  `)).rejects.toThrow(/part/)
  await expect(db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-blank-start', '${JSON.stringify({ ...base, startDate: '' })}'::jsonb)
  `)).rejects.toThrow(/start date/)
  await expect(db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-neg', '${JSON.stringify({ ...base, components: [{ ...base.components[0], termMonths: -1 }] })}'::jsonb)
  `)).rejects.toThrow(/positive/)
  await db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-ok', '${JSON.stringify(base)}'::jsonb)
  `)
  await db.exec(`reset role`)
  const stored = await db.query(`select id from public.warranties where id = 'w-ok'`)
  expect(stored.rows).toHaveLength(1)
})

it('lets an option term beat a copied pricebook lifetime on the line (#617)', async () => {
  const resolved = await db.query<{ warranty_resolve_term: { months: number | null } }>(`
    select public.warranty_resolve_term(
      '${org}'::uuid,
      '{"name":"Precision-bearing rollers","catalogId":"hw-roll-best","warrantyMonths":null}'::jsonb,
      'rollers',
      '{"springs":null,"rollers":24,"parts":12}'::jsonb,
      ''
    ) as warranty_resolve_term
  `)
  expect(resolved.rows[0]!.warranty_resolve_term).toEqual({ months: 24 })
})
