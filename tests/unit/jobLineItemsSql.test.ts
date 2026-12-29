// Empty-invoice migration on a scratch Postgres. Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const orgA = '11111111-1111-4111-8111-111111111111'
const orgB = '22222222-2222-4222-8222-222222222222'
const customerMigration = readFileSync('supabase/migrations/20261228220000_job_customer_required.sql', 'utf8')
const migration = readFileSync('supabase/migrations/20261229150000_job_line_items_required.sql', 'utf8')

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
  `)
  await db.exec(customerMigration)
  await db.exec(`
    insert into public.jobs (org_id, id, data) values
      ('${orgA}', 'j-empty-paid', '{"status":"paid","customer":{"name":"Pat"},"items":[],"invoiceId":"inv-empty"}'::jsonb),
      ('${orgB}', 'j-other', '{"status":"scheduled","customer":{"name":"Other"},"items":[]}'::jsonb);
    insert into public.invoices (org_id, id, data) values
      ('${orgA}', 'inv-empty', '{"jobId":"j-empty-paid","status":"paid","total":0,"items":[],"customer":{"name":"Pat"}}'::jsonb);
  `)
  await db.exec(migration)
}, 30000)

afterAll(async () => { await db.close() })

it('leaves an existing empty paid invoice and job unchanged', async () => {
  const job = await db.query<{ data: { status: string, items: unknown[] } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-empty-paid'`, [orgA],
  )
  expect(job.rows[0]!.data.status).toBe('paid')
  expect(job.rows[0]!.data.items).toEqual([])
  const inv = await db.query<{ data: { status: string, total: number } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv-empty'`, [orgA],
  )
  expect(inv.rows[0]!.data).toMatchObject({ status: 'paid', total: 0 })
})

it('lets an existing empty paid job be edited so it can keep syncing', async () => {
  await db.exec(`
    update public.jobs
      set data = data || '{"notes":"kept"}'::jsonb
      where org_id = '${orgA}' and id = 'j-empty-paid'
  `)
  const job = await db.query<{ data: { notes: string, status: string } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-empty-paid'`, [orgA],
  )
  expect(job.rows[0]!.data).toMatchObject({ notes: 'kept', status: 'paid' })
})

it('refuses a new invoice or a new invoiced/paid job when there are no line items', async () => {
  await db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-diag', '{"status":"completed","customer":{"name":"Pat"},"items":[]}'::jsonb)
  `)
  await expect(db.exec(`
    insert into public.invoices (org_id, id, data)
    values ('${orgA}', 'inv-new', '{"jobId":"j-diag","status":"paid","total":0,"items":[],"customer":{"name":"Pat"}}'::jsonb)
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
  await expect(db.exec(`
    update public.jobs set data = data || '{"status":"paid"}'::jsonb
    where org_id = '${orgA}' and id = 'j-diag'
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
})

it('allows completing a job with no items, and invoicing a $0 named line', async () => {
  await db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-complete', '{"status":"scheduled","customer":{"name":"Pat"},"items":[]}'::jsonb);
    update public.jobs set data = data || '{"status":"completed"}'::jsonb
      where org_id = '${orgA}' and id = 'j-complete';
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-free', '{"status":"completed","customer":{"name":"Pat"},"items":[{"name":"Warranty callback","qty":1,"price":0}]}'::jsonb);
    insert into public.invoices (org_id, id, data)
    values ('${orgA}', 'inv-free', '{"jobId":"j-free","status":"paid","total":0,"items":[{"name":"Warranty callback","qty":1,"price":0}],"customer":{"name":"Pat"}}'::jsonb);
    update public.jobs set data = data || '{"status":"paid"}'::jsonb
      where org_id = '${orgA}' and id = 'j-free';
  `)
  const free = await db.query<{ data: { status: string } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-free'`, [orgA],
  )
  expect(free.rows[0]!.data.status).toBe('paid')
})

it('upserts an existing empty paid job and invoice, including a notes edit', async () => {
  await db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-empty-paid', '{"status":"paid","customer":{"name":"Pat"},"items":[],"invoiceId":"inv-empty","notes":"gate code"}'::jsonb)
    on conflict (org_id, id) do update set data = excluded.data;
    insert into public.invoices (org_id, id, data)
    values ('${orgA}', 'inv-empty', '{"jobId":"j-empty-paid","status":"paid","total":0,"items":[],"customer":{"name":"Pat"},"description":"legacy"}'::jsonb)
    on conflict (org_id, id) do update set data = excluded.data;
  `)
  const job = await db.query<{ data: { notes: string, status: string, items: unknown[] } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-empty-paid'`, [orgA],
  )
  expect(job.rows[0]!.data).toMatchObject({ notes: 'gate code', status: 'paid', items: [] })
  const inv = await db.query<{ data: { description: string, status: string, items: unknown[] } }>(
    `select data from public.invoices where org_id = $1 and id = 'inv-empty'`, [orgA],
  )
  expect(inv.rows[0]!.data).toMatchObject({ description: 'legacy', status: 'paid', items: [] })
})

it('refuses upserting an existing empty completed or scheduled job into invoiced or paid', async () => {
  await db.exec(`
    insert into public.jobs (org_id, id, data) values
      ('${orgA}', 'j-empty-completed', '{"status":"completed","customer":{"name":"Pat"},"items":[]}'::jsonb),
      ('${orgA}', 'j-empty-scheduled', '{"status":"scheduled","customer":{"name":"Pat"},"items":[]}'::jsonb)
  `)
  await expect(db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-empty-completed', '{"status":"paid","customer":{"name":"Pat"},"items":[]}'::jsonb)
    on conflict (org_id, id) do update set data = excluded.data
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
  await expect(db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-empty-scheduled', '{"status":"invoiced","customer":{"name":"Pat"},"items":[]}'::jsonb)
    on conflict (org_id, id) do update set data = excluded.data
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
  const completed = await db.query<{ data: { status: string } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-empty-completed'`, [orgA],
  )
  const scheduled = await db.query<{ data: { status: string } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-empty-scheduled'`, [orgA],
  )
  expect(completed.rows[0]!.data.status).toBe('completed')
  expect(scheduled.rows[0]!.data.status).toBe('scheduled')
})

it('still refuses a brand-new empty invoiced or paid job and a brand-new empty invoice', async () => {
  await expect(db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-new-paid', '{"status":"paid","customer":{"name":"Pat"},"items":[]}'::jsonb)
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
  await expect(db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-new-invoiced', '{"status":"invoiced","customer":{"name":"Pat"},"items":[]}'::jsonb)
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
  await db.exec(`
    insert into public.jobs (org_id, id, data)
    values ('${orgA}', 'j-new-complete', '{"status":"completed","customer":{"name":"Pat"},"items":[]}'::jsonb)
  `)
  await expect(db.exec(`
    insert into public.invoices (org_id, id, data)
    values ('${orgA}', 'inv-brand-new', '{"jobId":"j-new-complete","status":"unpaid","total":0,"items":[],"customer":{"name":"Pat"}}'::jsonb)
  `)).rejects.toThrow(/Add at least one line item before invoicing this job/)
})

it('keeps job_has_customer working and does not change the other company', async () => {
  await db.exec('set role authenticated')
  try {
    const allowed = await db.query<{ customer: boolean, items: boolean }>(
      `select public.job_has_customer('{"customer":{"name":"Pat"}}'::jsonb) as customer,
              public.job_has_line_items('{"items":[{"name":"Springs"}]}'::jsonb) as items`,
    )
    expect(allowed.rows[0]).toEqual({ customer: true, items: true })
  } finally {
    await db.exec('reset role')
  }
  const other = await db.query<{ data: { status: string } }>(
    `select data from public.jobs where org_id = $1 and id = 'j-other'`, [orgB],
  )
  expect(other.rows[0]!.data.status).toBe('scheduled')
})
