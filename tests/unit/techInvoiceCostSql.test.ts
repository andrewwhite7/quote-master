// Tech invoice cost privacy. Scratch Postgres only.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const org = '11111111-1111-4111-8111-111111111111'
const owner = '33333333-3333-4333-8333-333333333333'
const tech = '22222222-2222-4222-8222-222222222222'
const other = '44444444-4444-4444-8444-444444444444'
const lookup = readFileSync('supabase/migrations/20270101060000_tech_invoice_job_lookup.sql', 'utf8')
const privacy = readFileSync('supabase/migrations/20270101170000_tech_invoice_cost_privacy.sql', 'utf8')
const merge = readFileSync('supabase/migrations/20270101180000_tech_invoice_payment_merge.sql', 'utf8')
const followups = readFileSync('supabase/migrations/20270101190000_tech_invoice_payment_followups.sql', 'utf8')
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
    insert into public.members values
      ('${org}', '${owner}', 'owner', true),
      ('${org}', '${tech}', 'tech', true),
      ('${org}', '${other}', 'tech', true);
    create or replace function public.my_role(org uuid) returns text language sql stable as $$
      select role from public.members where org_id = $1 and user_id = auth.uid() and active
    $$;
    create or replace function public.job_assignee_ids(data jsonb) returns text[] language sql immutable as $$
      select case
        when jsonb_typeof(data -> 'assigneeIds') = 'array' then array(select jsonb_array_elements_text(data -> 'assigneeIds'))
        when coalesce(data ->> 'assigneeId', '') <> '' then array[data ->> 'assigneeId']
        else array[]::text[]
      end
    $$;
    create or replace function public.job_is_unassigned(data jsonb) returns boolean language sql immutable as $$
      select cardinality(public.job_assignee_ids(data)) = 0
    $$;
    create or replace function public.tech_may_access_job(data jsonb) returns boolean language sql stable as $$
      select public.job_is_unassigned(data) or (auth.uid() is not null and auth.uid()::text = any(public.job_assignee_ids(data)))
    $$;
    create or replace function public.payment_key(p jsonb) returns text language sql immutable as $$
      select coalesce(p->>'id', 'stripe:' || (p->'stripe'->>'sessionId'), 'at:' || (p->>'at') || '|' || (p->>'method') || '|' || (p->>'amount'))
    $$;
    create or replace function public.merge_payments(a jsonb, b jsonb) returns jsonb language sql immutable as $$
      select coalesce(jsonb_agg(p order by p->>'at', payment_key(p)), '[]'::jsonb)
      from (
        select distinct on (k) value as p
        from (
          select 0 as src, value, payment_key(value) as k from jsonb_array_elements(coalesce(a, '[]'::jsonb))
          union all
          select 1 as src, value, payment_key(value) as k from jsonb_array_elements(coalesce(b, '[]'::jsonb))
        ) unioned
        order by k, src
      ) merged
    $$;
    create or replace function public.invoice_payments(d jsonb) returns jsonb language sql immutable as $$
      select public.merge_payments(
        case when jsonb_typeof(d -> 'payments') = 'array' then d -> 'payments' else '[]'::jsonb end,
        case when jsonb_typeof(d -> 'payment') = 'object' then jsonb_build_array(d -> 'payment') else '[]'::jsonb end
      )
    $$;
    create or replace function public.without_costs(value jsonb)
    returns jsonb language plpgsql immutable as $$
    declare result jsonb;
    begin
      if value is null then return null; end if;
      case jsonb_typeof(value)
        when 'object' then
          select coalesce(jsonb_object_agg(key, public.without_costs(val)), '{}'::jsonb)
            into result from jsonb_each(value) as entry(key, val)
            where key <> 'cost' and key <> 'partsCost';
        when 'array' then
          select coalesce(jsonb_agg(public.without_costs(val)), '[]'::jsonb)
            into result from jsonb_array_elements(value) as entry(val);
        else result := value;
      end case;
      return result;
    end
    $$;
    create table public.jobs (org_id uuid, id text, data jsonb, deleted boolean default false, primary key (org_id, id));
    create table public.invoices (
      org_id uuid, id text, number integer, data jsonb, deleted boolean default false,
      rev bigint not null default 0, updated_at timestamptz not null default now(), updated_by uuid,
      primary key (org_id, id)
    );
    insert into public.jobs values
      ('${org}', 'job-mine', '{"status":"invoiced","assigneeId":"${tech}","assigneeIds":["${tech}"],"invoiceId":"inv-mine"}'::jsonb, false),
      ('${org}', 'job-crew', '{"status":"invoiced","assigneeIds":["${tech}","${other}"],"invoiceId":"inv-crew"}'::jsonb, false),
      ('${org}', 'job-other', '{"status":"invoiced","assigneeId":"${other}","invoiceId":"inv-other"}'::jsonb, false);
    insert into public.invoices (org_id, id, number, data, deleted, rev) values
      ('${org}', 'inv-mine', 1102, '{"jobId":"job-mine","customer":{"name":"Pat"},"items":[{"id":"l1","name":"Spring","qty":1,"price":180,"cost":42.5}],"partsCost":9,"total":180,"status":"unpaid","payments":[],"updatedAt":"2026-12-28T16:00:00.000Z"}'::jsonb, false, 1),
      ('${org}', 'inv-crew', 1103, '{"jobId":"job-crew","items":[{"id":"l1","name":"Cable","qty":1,"price":90,"cost":11}],"total":90,"status":"unpaid","payments":[]}'::jsonb, false, 1),
      ('${org}', 'inv-other', 1104, '{"jobId":"job-other","items":[{"id":"l1","name":"Opener","qty":1,"price":200,"cost":80}],"total":200,"status":"unpaid"}'::jsonb, false, 1),
      ('${org}', 'inv-orphan', 1105, '{"customer":{"name":"No job"},"items":[{"id":"l1","name":"Call","qty":1,"price":50,"cost":5}],"total":50,"status":"unpaid"}'::jsonb, false, 1);
    grant usage on schema public, auth to authenticated;
    grant select on public.members, public.jobs to authenticated;
    grant select, update on public.invoices to authenticated;
    grant execute on function public.my_role(uuid), public.tech_may_access_job(jsonb), public.without_costs(jsonb), auth.uid() to authenticated;
    alter table public.invoices enable row level security;
    create policy "owners admins read invoices" on public.invoices
      for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
    create policy "owners admins edit invoices" on public.invoices
      for update to authenticated using (public.my_role(org_id) in ('owner', 'admin'))
      with check (public.my_role(org_id) in ('owner', 'admin'));
  `)
  await db.exec(lookup)
  await db.exec(guard)
  await db.exec(privacy)
  await db.exec(merge)
  await db.exec(followups)
})

afterAll(async () => { await db.close() })

async function asUser(id: string) {
  await db.exec(`reset role`)
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  await db.exec(`set role authenticated`)
}

it('lets a tech query invoice rows and hides cost, including a second assigned job', async () => {
  await asUser(tech)
  const raw = await db.query(`select id, data from public.invoices`)
  expect(raw.rows).toEqual([])

  const rows = await db.query<{ id: string, data: { items: Array<{ cost?: number, price: number }>, partsCost?: number, total: number } }>(
    `select id, data from public.tech_invoice_rows('${org}')`,
  )
  expect(rows.rows.map((r) => r.id).sort()).toEqual(['inv-crew', 'inv-mine'])
  expect(JSON.stringify(rows.rows)).not.toMatch(/"cost"/)
  expect(JSON.stringify(rows.rows)).not.toMatch(/"partsCost"/)
  expect(rows.rows.find((r) => r.id === 'inv-mine')!.data.items[0]!.price).toBe(180)
  expect(rows.rows.find((r) => r.id === 'inv-mine')!.data.total).toBe(180)
  await db.exec(`reset role`)
})

it('does not return another tech’s invoice or an invoice with no job', async () => {
  await asUser(tech)
  const rows = await db.query<{ id: string }>(`select id from public.tech_invoice_rows('${org}')`)
  expect(rows.rows.map((r) => r.id)).not.toContain('inv-other')
  expect(rows.rows.map((r) => r.id)).not.toContain('inv-orphan')
  await db.exec(`reset role`)
})

it('records a tech payment and keeps the stored cost', async () => {
  await asUser(tech)
  const paid = await db.query<{ data: { payments: unknown[], items: Array<{ cost?: number }>, total: number, status: string } }>(`
    select data from public.tech_record_invoice_payment(
      '${org}',
      'inv-mine',
      '{"payments":[{"id":"p1","method":"cash","amount":40,"at":"2026-12-28T17:00:00.000Z"}],"status":"partial","updatedAt":"2026-12-28T17:00:00.000Z","items":[{"id":"l1","name":"Spring","qty":1,"price":180}],"total":1}'::jsonb,
      1
    )
  `)
  expect(paid.rows).toHaveLength(1)
  expect(JSON.stringify(paid.rows[0]!.data)).not.toMatch(/"cost"/)
  expect(paid.rows[0]!.data.total).toBe(180)
  expect(paid.rows[0]!.data.payments).toHaveLength(1)
  await db.exec(`reset role`)

  const stored = await db.query<{ data: { total: number, items: Array<{ cost: number }>, partsCost: number, payments: unknown[] } }>(
    `select data from public.invoices where id = 'inv-mine'`,
  )
  expect(stored.rows[0]!.data.total).toBe(180)
  expect(stored.rows[0]!.data.items[0]!.cost).toBe(42.5)
  expect(stored.rows[0]!.data.partsCost).toBe(9)
  expect(stored.rows[0]!.data.payments).toHaveLength(1)
})

it('keeps an office payment and an earlier offline tech payment', async () => {
  await db.exec(`
    update public.invoices
    set data = data || '{"payments":[{"id":"office-a","method":"cash","amount":20,"at":"2026-12-28T18:05:00.000Z"}],"status":"partial"}'::jsonb
    where id = 'inv-crew'
  `)
  await asUser(tech)
  const paid = await db.query<{ data: { payments: Array<{ id: string }>, total: number } }>(`
    select data from public.tech_record_invoice_payment(
      '${org}',
      'inv-crew',
      '{"payments":[{"id":"tech-b","method":"check","amount":15,"at":"2026-12-28T18:00:00.000Z"},{"id":"office-a","method":"cash","amount":20,"at":"2026-12-28T18:05:00.000Z"}],"updatedAt":"2026-12-28T18:06:00.000Z"}'::jsonb,
      1
    )
  `)
  expect(paid.rows).toHaveLength(1)
  expect(paid.rows[0]!.data.payments.map((p) => p.id).sort()).toEqual(['office-a', 'tech-b'])
  expect(paid.rows[0]!.data.total).toBe(90)
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { payments: Array<{ id: string }>, items: Array<{ cost: number }> } }>(
    `select data from public.invoices where id = 'inv-crew'`,
  )
  expect(stored.rows[0]!.data.payments.map((p) => p.id).sort()).toEqual(['office-a', 'tech-b'])
  expect(stored.rows[0]!.data.items[0]!.cost).toBe(11)
})

it('refuses a tech table update and a payment on someone else’s invoice', async () => {
  await asUser(tech)
  await db.exec(`update public.invoices set data = data || '{"total":1}'::jsonb where id = 'inv-crew'`)
  await expect(db.query(`
    select public.tech_record_invoice_payment(
      '${org}',
      'inv-other',
      '{"payments":[{"id":"p2","method":"check","amount":10,"at":"2026-12-28T18:00:00.000Z"}]}'::jsonb,
      1
    )
  `)).rejects.toThrow(/payment/)
  await db.exec(`reset role`)
  const crew = await db.query<{ data: { total: number } }>(`select data from public.invoices where id = 'inv-crew'`)
  expect(crew.rows[0]!.data.total).toBe(90)
})

it('does not restore a payment the office deleted when a tech resends it', async () => {
  await asUser(owner)
  await db.exec(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[{"id":"gone","method":"cash","amount":10,"at":"2026-12-28T17:00:00.000Z"}]'::jsonb) || '{"status":"partial"}'::jsonb
    where id = 'inv-mine'
  `)
  await db.exec(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[]'::jsonb) || '{"status":"unpaid"}'::jsonb
    where id = 'inv-mine'
  `)
  await asUser(tech)
  const resent = await db.query<{ data: { payments: Array<{ id: string }> } }>(`
    select data from public.tech_record_invoice_payment(
      '${org}',
      'inv-mine',
      '{"payments":[{"id":"gone","method":"cash","amount":10,"at":"2026-12-28T17:00:00.000Z"},{"id":"fresh","method":"check","amount":12,"at":"2026-12-28T19:00:00.000Z"}],"updatedAt":"1999-01-01T00:00:00.000Z"}'::jsonb,
      null
    )
  `)
  expect(resent.rows).toHaveLength(1)
  expect(resent.rows[0]!.data.payments.map((p) => p.id)).toEqual(['fresh'])
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { payments: Array<{ id: string }>, updatedAt: string, items: Array<{ cost: number }> } }>(
    `select data from public.invoices where id = 'inv-mine'`,
  )
  expect(stored.rows[0]!.data.payments.map((p) => p.id)).toEqual(['fresh'])
  expect(stored.rows[0]!.data.updatedAt).not.toBe('1999-01-01T00:00:00.000Z')
  expect(stored.rows[0]!.data.items[0]!.cost).toBe(42.5)
})

it('lets the owner still read cost', async () => {
  await asUser(owner)
  const row = await db.query<{ data: { items: Array<{ cost: number }>, partsCost: number } }>(
    `select data from public.invoices where id = 'inv-mine'`,
  )
  expect(row.rows[0]!.data.items[0]!.cost).toBe(42.5)
  expect(row.rows[0]!.data.partsCost).toBe(9)
  await expect(db.query(`select public.tech_invoice_rows('${org}')`)).rejects.toThrow(/not authorized/)
  await db.exec(`reset role`)
})
