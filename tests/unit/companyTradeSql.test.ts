// Company trade migration on a scratch Postgres. Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const migration = readFileSync('supabase/migrations/20261231160000_company_trade.sql', 'utf8')
const trueSafe = '11111111-1111-4111-8111-111111111111'
const otherShop = '22222222-2222-4222-8222-222222222222'
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const admin = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const tech = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    grant anon to current_user;

    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
    create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    create table public.organizations (
      id uuid primary key,
      name text not null,
      settings jsonb not null default '{}'::jsonb
    );
    create table public.members (
      org_id uuid not null,
      user_id uuid not null,
      role text not null,
      active boolean not null default true,
      primary key (org_id, user_id)
    );
    create or replace function public.my_role(org uuid)
    returns text language sql stable security definer set search_path = public as $$
      select role from public.members where org_id = org and user_id = auth.uid() and active
    $$;

    create table public.catalog_items (
      org_id uuid not null, id text not null, data jsonb not null, position integer not null default 0,
      primary key (org_id, id)
    );
    create table public.templates (
      org_id uuid not null, id text not null, data jsonb not null, position integer not null default 0,
      primary key (org_id, id)
    );
    create table public.owner_welcomes (
      org_id uuid primary key, owner_id uuid not null
    );

    alter table public.organizations enable row level security;
    create policy "members read their company" on public.organizations
      for select to authenticated using (public.my_role(id) is not null);
    create policy "owners and admins edit company" on public.organizations
      for update to authenticated
      using (public.my_role(id) in ('owner', 'admin'))
      with check (public.my_role(id) in ('owner', 'admin'));

    grant usage on schema public to authenticated, anon, service_role;
    grant select, update on public.organizations to authenticated;
    grant select on public.members to authenticated;

    insert into public.organizations (id, name) values
      ('${trueSafe}', 'True Safe Garage Doors'),
      ('${otherShop}', 'Existing Shop');
    insert into public.members (org_id, user_id, role) values
      ('${trueSafe}', '${owner}', 'owner'),
      ('${trueSafe}', '${admin}', 'admin'),
      ('${trueSafe}', '${tech}', 'tech');
    insert into public.catalog_items (org_id, id, data) values
      ('${trueSafe}', 'st-spring-pair', '{"id":"st-spring-pair"}'::jsonb);
  `)
  await db.exec(migration)
})

afterAll(async () => { await db.close() })

it('backfills every existing company, including True Safe, to garage_doors', async () => {
  const rows = await db.query<{ id: string, name: string, trade: string }>('select id, name, trade from public.organizations order by name')
  expect(rows.rows).toEqual([
    { id: otherShop, name: 'Existing Shop', trade: 'garage_doors' },
    { id: trueSafe, name: 'True Safe Garage Doors', trade: 'garage_doors' },
  ])
})

it('is idempotent and keeps garage_doors on a second run', async () => {
  await db.exec(migration)
  const again = await db.query<{ trade: string }>(`select trade from public.organizations where id = '${trueSafe}'`)
  expect(again.rows[0]?.trade).toBe('garage_doors')
  const catalog = await db.query(`select id from public.catalog_items where org_id = '${trueSafe}'`)
  expect(catalog.rows).toHaveLength(1)
})

it('lets members read trade and lets only the owner change it', async () => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${owner}', false); set role authenticated;`)
  const seen = await db.query<{ trade: string }>(`select trade from public.organizations where id = '${trueSafe}'`)
  expect(seen.rows[0]?.trade).toBe('garage_doors')
  await db.exec(`update public.organizations set trade = 'other' where id = '${trueSafe}'`)
  const changed = await db.query<{ trade: string }>(`select trade from public.organizations where id = '${trueSafe}'`)
  expect(changed.rows[0]?.trade).toBe('other')
  await db.exec(`update public.organizations set trade = 'garage_doors' where id = '${trueSafe}'`)
  await db.exec('reset role')

  await db.exec(`select set_config('request.jwt.claim.sub', '${admin}', false); set role authenticated;`)
  await expect(db.exec(`update public.organizations set trade = 'other' where id = '${trueSafe}'`)).rejects.toThrow(/only the owner/)
  await db.exec('reset role')

  await db.exec(`select set_config('request.jwt.claim.sub', '${tech}', false); set role authenticated;`)
  await db.exec(`update public.organizations set trade = 'other' where id = '${trueSafe}'`)
  await db.exec('reset role')
  const afterTech = await db.query<{ trade: string }>(`select trade from public.organizations where id = '${trueSafe}'`)
  expect(afterTech.rows[0]?.trade).toBe('garage_doors')

  const kept = await db.query<{ n: number }>(`select count(*)::int as n from public.catalog_items where org_id = '${trueSafe}'`)
  expect(kept.rows[0]?.n).toBe(1)
})

it('rejects an unknown trade', async () => {
  await expect(db.exec(`update public.organizations set trade = 'hvac' where id = '${otherShop}'`)).rejects.toThrow()
})
