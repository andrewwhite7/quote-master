// Parts-cost migration on a scratch Postgres. Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const org = '11111111-1111-4111-8111-111111111111'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;

    create table public.catalog_items (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      primary key (org_id, id)
    );
    create table public.quotes (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      primary key (org_id, id)
    );
    create table public.jobs (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      primary key (org_id, id)
    );
    create table public.invoices (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      primary key (org_id, id)
    );
    create or replace function public.without_costs(value jsonb)
    returns jsonb language sql immutable as $$ select value $$;
    create or replace function public.job_without_money(value jsonb)
    returns jsonb language sql immutable as $$ select value $$;
    create or replace function public.merge_line_private(old_items jsonb, new_items jsonb, preserve_price boolean)
    returns jsonb language sql immutable as $$ select new_items $$;
    create or replace function public.merge_job_private(old_data jsonb, new_data jsonb)
    returns jsonb language sql immutable as $$ select new_data $$;
  `)
  await db.exec(readFileSync('supabase/migrations/20261228120000_parts_cost.sql', 'utf8'))
}, 30000)

afterAll(async () => {
  await db.close()
})

it('exposes nullable unit cost and keeps existing rows working', async () => {
  await db.exec(`
    insert into public.catalog_items (org_id, id, data) values
      ('${org}', 'plain', '{"name":"Spring","price":100}'::jsonb),
      ('${org}', 'costed', '{"name":"Roller","price":12,"cost":4.05}'::jsonb);
  `)
  const rows = await db.query<{ id: string, unit_cost: string | null }>(
    `select id, unit_cost::text from public.catalog_items order by id`,
  )
  expect(rows.rows).toEqual([
    { id: 'costed', unit_cost: '4.05' },
    { id: 'plain', unit_cost: null },
  ])
})

it('rejects a negative line cost and a negative job parts cost', async () => {
  await expect(db.exec(`
    insert into public.quotes (org_id, id, data)
    values ('${org}', 'q-bad', '{"options":[{"items":[{"cost":-1}]}]}'::jsonb)
  `)).rejects.toThrow(/cost must be zero or more/)
  await expect(db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${org}', 'j-bad', '{"partsCost":-2,"items":[]}'::jsonb)
  `)).rejects.toThrow(/cost must be zero or more/)
})

it('strips cost and partsCost from a tech job payload', async () => {
  const result = await db.query<{ clean: { items: Array<{ cost?: number, price: number }>, partsCost?: number } }>(`
    select public.job_without_money('{"invoiceId":"inv","partsCost":18,"items":[{"name":"Spring","price":180,"cost":40}]}'::jsonb) as clean
  `)
  const clean = result.rows[0]!.clean
  expect(clean.partsCost).toBeUndefined()
  expect(clean.items[0]!.cost).toBeUndefined()
  expect(clean.items[0]!.price).toBe(0)
  expect(JSON.stringify(clean)).not.toMatch(/"cost"|partsCost/)
})
