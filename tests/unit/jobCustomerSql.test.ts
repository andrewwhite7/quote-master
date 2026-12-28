// Job-customer migration on a scratch Postgres. Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const orgA = '11111111-1111-4111-8111-111111111111'
const orgB = '22222222-2222-4222-8222-222222222222'
const migration = readFileSync('supabase/migrations/20261228220000_job_customer_required.sql', 'utf8')

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    grant anon to current_user;
    create table public.jobs (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create table public.invoices (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create table public.warranties (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create or replace function public.my_role(org uuid) returns text language sql stable as $$ select 'owner'::text $$;
    create or replace function public.warranty_record_for_tech_insert(p_org_id uuid, p_id text, p_data jsonb) returns jsonb language sql as $$ select p_data $$;
    create or replace function public.warranty_tech_update_is_supersede(old_data jsonb, new_data jsonb) returns boolean language sql as $$ select false $$;
    create or replace function public.merge_warranty_for_tech(old_data jsonb, new_data jsonb) returns jsonb language sql as $$ select old_data $$;
    grant usage on schema public to authenticated, anon;
    grant select, insert, update on public.jobs, public.invoices, public.warranties to authenticated;

    insert into public.jobs (org_id, id, data) values
      ('${orgA}', 'j1', '{"status":"invoiced","customerId":"c1","customer":{"name":"Pat Homeowner","phone":"469-555-0100","email":"pat@example.com","address":"1 Main St"}}'::jsonb),
      ('${orgB}', 'j1', '{"status":"invoiced","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb);
    insert into public.invoices (org_id, id, data) values
      ('${orgA}', 'inv1', '{"jobId":"j1","status":"paid","total":400,"customer":{"name":"","phone":"","email":"","address":""},"payments":[{"id":"p1","method":"cash","amount":400}],"payment":{"id":"p1","method":"cash","amount":400}}'::jsonb),
      ('${orgB}', 'inv1', '{"jobId":"j1","status":"unpaid","total":50,"customer":{"name":"","phone":"","email":"","address":""}}'::jsonb);
    insert into public.warranties (org_id, id, data) values
      ('${orgA}', 'w_j1', '{"source":"job","jobId":"j1","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb),
      ('${orgA}', 'w_transfer', '{"source":"job","jobId":"j1","customerId":"c-buyer","customer":{"name":"Buyer","phone":"","email":"","address":""}}'::jsonb);
  `)
  await db.exec(migration)
}, 30000)

afterAll(async () => { await db.close() })

it('backfills the invoice and job warranty from the job, keeps payment amounts, and leaves the other company alone', async () => {
  const inv = await db.query<{ data: { customer: { name: string, email: string }, customerId: string, total: number, payments: Array<{ amount: number }> } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv1'`, [orgA],
  )
  expect(inv.rows[0]!.data.customer.name).toBe('Pat Homeowner')
  expect(inv.rows[0]!.data.customer.email).toBe('pat@example.com')
  expect(inv.rows[0]!.data.customerId).toBe('c1')
  expect(inv.rows[0]!.data.total).toBe(400)
  expect(inv.rows[0]!.data.payments[0]!.amount).toBe(400)

  const war = await db.query<{ data: { customer: { name: string }, customerId: string } }>(
    `select data from public.warranties where org_id = $1 and id = 'w_j1'`, [orgA],
  )
  expect(war.rows[0]!.data.customer.name).toBe('Pat Homeowner')
  expect(war.rows[0]!.data.customerId).toBe('c1')

  const transferred = await db.query<{ data: { customerId: string, customer: { name: string } } }>(
    `select data from public.warranties where org_id = $1 and id = 'w_transfer'`, [orgA],
  )
  expect(transferred.rows[0]!.data.customerId).toBe('c-buyer')
  expect(transferred.rows[0]!.data.customer.name).toBe('Buyer')

  const other = await db.query<{ data: { customer: { name: string } } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv1'`, [orgB],
  )
  expect(other.rows[0]!.data.customer.name).toBe('')
})

it('is idempotent and refuses to finish a nameless job', async () => {
  await db.exec(migration)
  const inv = await db.query<{ data: { customer: { name: string } } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv1'`, [orgA],
  )
  expect(inv.rows[0]!.data.customer.name).toBe('Pat Homeowner')

  await expect(db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-blank', '{"status":"completed","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb)
  `)).rejects.toThrow(/Add a customer before completing or invoicing this job/)

  await db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-ok', '{"status":"scheduled","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb)
  `)
  await expect(db.exec(`
    update public.jobs set data = data || '{"status":"completed"}'::jsonb
    where org_id = '${orgA}' and id = 'j-ok'
  `)).rejects.toThrow(/Add a customer before completing or invoicing this job/)
})

it('lets authenticated call job_has_customer and write a finished job that has a customer', async () => {
  await db.exec('set role authenticated')
  try {
    const allowed = await db.query<{ ok: boolean }>(
      `select public.job_has_customer('{"customer":{"name":"Pat Homeowner"}}'::jsonb) as ok`,
    )
    expect(allowed.rows[0]!.ok).toBe(true)
    await db.exec(`
      insert into public.jobs (org_id, id, data)
      values ('${orgA}', 'j-auth', '{"status":"completed","customerId":"c-auth","customer":{"name":"Auth Owner","phone":"","email":"","address":""}}'::jsonb)
    `)
  } finally {
    await db.exec('reset role')
  }
})

it('drops a stale customerId when the job keeps a name but no saved customer, and skips deleted rows', async () => {
  await db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-name', '{"status":"invoiced","customerId":"c-old","customer":{"name":"Named Only","phone":"","email":"named@example.com","address":""}}'::jsonb);
    insert into public.invoices (org_id, id, data)
    values ('${orgA}', 'inv-name', '{"jobId":"j-name","status":"unpaid","total":10,"customerId":"c-old","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb);
    insert into public.warranties (org_id, id, data)
    values ('${orgA}', 'w_j-name', '{"source":"job","jobId":"j-name","customerId":"c-old","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb);
    update public.jobs
      set data = '{"status":"invoiced","customer":{"name":"Named Only","phone":"","email":"named@example.com","address":""}}'::jsonb
      where org_id = '${orgA}' and id = 'j-name';
    insert into public.jobs (org_id, id, data, deleted)
    values ('${orgA}', 'j-deleted', '{"status":"completed","customer":{"name":"","phone":"","email":"","address":""}}'::jsonb, true);
  `)
  const inv = await db.query<{ data: { customer: { name: string }, customerId?: string } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv-name'`, [orgA],
  )
  expect(inv.rows[0]!.data.customer.name).toBe('Named Only')
  expect(inv.rows[0]!.data.customerId ?? '').toBe('')
  const war = await db.query<{ data: { customerId?: string } }>(
    `select data from public.warranties where org_id = $1 and id = 'w_j-name'`, [orgA],
  )
  expect(war.rows[0]!.data.customerId ?? '').toBe('')
})

it('copies a later customer correction onto the invoice', async () => {
  await db.exec(`
    update public.jobs
      set data = data || '{"customerId":"c2","customer":{"name":"Riley Homeowner","phone":"","email":"riley@example.com","address":""}}'::jsonb
      where org_id = '${orgA}' and id = 'j1'
  `)
  const inv = await db.query<{ data: { customer: { name: string, email: string }, customerId: string, total: number } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv1'`, [orgA],
  )
  expect(inv.rows[0]!.data.customer.name).toBe('Riley Homeowner')
  expect(inv.rows[0]!.data.customer.email).toBe('riley@example.com')
  expect(inv.rows[0]!.data.customerId).toBe('c2')
  expect(inv.rows[0]!.data.total).toBe(400)
})
