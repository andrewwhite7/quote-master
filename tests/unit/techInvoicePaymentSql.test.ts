// Tech invoice payment guard. Scratch Postgres only.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const org = '11111111-1111-4111-8111-111111111111'
const owner = '33333333-3333-4333-8333-333333333333'
const tech = '22222222-2222-4222-8222-222222222222'
const guard = readFileSync('supabase/migrations/20270101050000_tech_invoice_payment_guard.sql', 'utf8')

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    create schema auth;
    create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create table public.members (org_id uuid, user_id uuid, role text, active boolean default true, primary key (org_id, user_id));
    insert into public.members values ('${org}', '${owner}', 'owner', true), ('${org}', '${tech}', 'tech', true);
    create or replace function public.my_role(org uuid) returns text language sql stable as $$
      select role from public.members where org_id = $1 and user_id = auth.uid() and active
    $$;
    create table public.invoices (
      org_id uuid, id text, number integer, data jsonb, deleted boolean default false, primary key (org_id, id)
    );
    insert into public.invoices values (
      '${org}', 'inv-1', 1102,
      '{"jobId":"job-1","customer":{"name":"Pat"},"items":[{"id":"l1","name":"Spring","qty":1,"price":180}],"total":180,"status":"unpaid","updatedAt":"2026-12-28T16:00:00.000Z"}'::jsonb,
      false
    );
    grant usage on schema public, auth to authenticated;
    grant select on public.members to authenticated;
    grant select, update on public.invoices to authenticated;
    grant execute on function public.my_role(uuid), auth.uid() to authenticated;
  `)
  await db.exec(guard)
})

afterAll(async () => { await db.close() })

async function asUser(id: string) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  await db.exec(`set role authenticated`)
}

it('rejects a tech edit of total, items, or discount', async () => {
  await asUser(tech)
  await expect(db.exec(`update public.invoices set data = data || '{"total":1}'::jsonb where id = 'inv-1'`)).rejects.toThrow(/payment/)
  await expect(db.exec(`update public.invoices set data = jsonb_set(data, '{items,0,price}', '1') where id = 'inv-1'`)).rejects.toThrow(/payment/)
  await expect(db.exec(`update public.invoices set data = jsonb_set(data, '{items,0,discount}', '{"type":"amount","value":50}') where id = 'inv-1'`)).rejects.toThrow(/payment/)
  await db.exec(`reset role`)
  const row = await db.query<{ data: { total: number } }>(`select data from public.invoices where id = 'inv-1'`)
  expect(row.rows[0]!.data.total).toBe(180)
})

it('accepts a tech payment that only appends a payment', async () => {
  await asUser(tech)
  await db.exec(`
    update public.invoices
    set data = data || '{"payments":[{"id":"p1","method":"cash","amount":40,"at":"2026-12-28T17:00:00.000Z"}],"status":"partial","updatedAt":"2026-12-28T17:00:00.000Z"}'::jsonb
    where id = 'inv-1'
  `)
  await db.exec(`reset role`)
  const row = await db.query<{ data: { total: number, payments: unknown[] } }>(`select data from public.invoices where id = 'inv-1'`)
  expect(row.rows[0]!.data.total).toBe(180)
  expect(row.rows[0]!.data.payments).toHaveLength(1)
})

it('leaves owner invoice edits unchanged', async () => {
  await asUser(owner)
  await db.exec(`update public.invoices set data = data || '{"total":200}'::jsonb where id = 'inv-1'`)
  await db.exec(`reset role`)
  const row = await db.query<{ data: { total: number } }>(`select data from public.invoices where id = 'inv-1'`)
  expect(row.rows[0]!.data.total).toBe(200)
})
