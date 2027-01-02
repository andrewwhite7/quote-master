// Office void payment (#636). Scratch Postgres only. Does not touch a hosted database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const org = '11111111-1111-4111-8111-111111111111'
const owner = '33333333-3333-4333-8333-333333333333'
const admin = '55555555-5555-4555-8555-555555555555'
const tech = '22222222-2222-4222-8222-222222222222'
const lookup = readFileSync('supabase/migrations/20270101060000_tech_invoice_job_lookup.sql', 'utf8')
const privacy = readFileSync('supabase/migrations/20270101170000_tech_invoice_cost_privacy.sql', 'utf8')
const merge = readFileSync('supabase/migrations/20270101180000_tech_invoice_payment_merge.sql', 'utf8')
const followups = readFileSync('supabase/migrations/20270101190000_tech_invoice_payment_followups.sql', 'utf8')
const guard = readFileSync('supabase/migrations/20270101050000_tech_invoice_payment_guard.sql', 'utf8')
const voids = readFileSync('supabase/migrations/20270102020000_void_invoice_payment.sql', 'utf8')
const refuseCard = readFileSync('supabase/migrations/20270102040000_refuse_card_payment_void.sql', 'utf8')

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
      ('${org}', '${admin}', 'admin', true),
      ('${org}', '${tech}', 'tech', true);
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
  // payment_key / merge helpers from the partial-payments migration, without rewriting live rows.
  await db.exec(`
    create function public.payment_key(p jsonb)
    returns text language sql immutable set search_path = public as $$
      select coalesce(p->>'id', 'stripe:' || (p->'stripe'->>'sessionId'), 'at:' || (p->>'at') || '|' || (p->>'method') || '|' || (p->>'amount'))
    $$;
    create function public.merge_payments(a jsonb, b jsonb)
    returns jsonb language sql immutable set search_path = public as $$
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
    create function public.invoice_payments(d jsonb)
    returns jsonb language sql immutable set search_path = public as $$
      select public.merge_payments(
        case when jsonb_typeof(d -> 'payments') = 'array' then d -> 'payments' else '[]'::jsonb end,
        case when jsonb_typeof(d -> 'payment') = 'object' then jsonb_build_array(d -> 'payment') else '[]'::jsonb end
      )
    $$;
  `)
  await db.exec(lookup)
  await db.exec(guard)
  await db.exec(privacy)
  await db.exec(merge)
  await db.exec(followups)
  await db.exec(`
    drop trigger if exists a_normalize_payments on public.invoices;
    create trigger a_normalize_payments before update on public.invoices
      for each row execute function public.normalize_invoice_payments();
  `)
  await db.exec(voids)
  await db.exec(refuseCard)
  await db.exec(`
    drop trigger if exists a_normalize_payments on public.invoices;
    create trigger a_normalize_payments before update on public.invoices
      for each row execute function public.normalize_invoice_payments();
  `)
})

afterAll(async () => { await db.close() })

async function asUser(id: string) {
  await db.exec(`reset role`)
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  await db.exec(`set role authenticated`)
}

async function seedInvoice(id: string, payments: unknown[], status: string, total = 100) {
  await db.exec(`reset role`)
  await db.exec(`
    insert into public.jobs (org_id, id, data, deleted) values
      ('${org}', 'job-${id}', '{"status":"${status === 'paid' ? 'paid' : 'invoiced'}","assigneeId":"${tech}","assigneeIds":["${tech}"],"invoiceId":"${id}"}'::jsonb, false)
    on conflict (org_id, id) do update set data = excluded.data;
    insert into public.invoices (org_id, id, number, data, deleted, rev) values
      ('${org}', '${id}', 1200, '{"jobId":"job-${id}","customer":{"name":"Pat"},"items":[{"id":"l1","name":"Spring","qty":1,"price":${total},"cost":9}],"partsCost":3,"total":${total},"status":"${status}","payments":${JSON.stringify(payments)},"updatedAt":"2026-12-28T16:00:00.000Z"}'::jsonb, false, 1)
    on conflict (org_id, id) do update set data = excluded.data, deleted = false;
  `)
}

it('lets an owner void a cash payment, keeps history, and recomputes unpaid', async () => {
  await seedInvoice('inv-void', [{ id: 'p1', method: 'cash', amount: 100, at: '2026-12-28T17:00:00.000Z', by: owner }], 'paid')
  await asUser(owner)
  const voided = await db.query<{ data: { status: string, payments: Array<{ id: string, voidReason: string, voidedAt: string }>, payment?: unknown } }>(`
    select data from public.void_invoice_payment('${org}', 'inv-void', 'p1', 'Entered twice')
  `)
  expect(voided.rows[0]!.data.status).toBe('unpaid')
  expect(voided.rows[0]!.data.payments).toHaveLength(1)
  expect(voided.rows[0]!.data.payments[0]).toMatchObject({ id: 'p1', voidReason: 'Entered twice' })
  expect(voided.rows[0]!.data.payments[0]!.voidedAt).toBeTruthy()
  expect(voided.rows[0]!.data.payment).toBeUndefined()
  await db.exec(`reset role`)
  const job = await db.query<{ data: { status: string } }>(`select data from public.jobs where id = 'job-inv-void'`)
  expect(job.rows[0]!.data.status).toBe('invoiced')
  const tomb = await db.query(`select payment_key from public.invoice_payment_tombstones where invoice_id = 'inv-void' and payment_key = 'p1'`)
  expect(tomb.rows).toHaveLength(1)
})

it('is idempotent and lets an admin void a partial payment back to part paid', async () => {
  await seedInvoice('inv-part', [
    { id: 'a', method: 'cash', amount: 40, at: '2026-12-28T17:00:00.000Z', by: owner },
    { id: 'b', method: 'check', amount: 60, at: '2026-12-28T18:00:00.000Z', by: owner },
  ], 'paid')
  await asUser(admin)
  await db.query(`select data from public.void_invoice_payment('${org}', 'inv-part', 'b', 'Wrong amount')`)
  const again = await db.query<{ data: { status: string, payments: Array<{ id: string, voidReason: string }> } }>(`
    select data from public.void_invoice_payment('${org}', 'inv-part', 'b', 'Entered twice')
  `)
  expect(again.rows[0]!.data.status).toBe('partial')
  expect(again.rows[0]!.data.payments.find((p) => p.id === 'b')?.voidReason).toBe('Wrong amount')
})

it('does not restore a voided payment when an offline tech resends it', async () => {
  await seedInvoice('inv-resend', [{ id: 'gone', method: 'cash', amount: 25, at: '2026-12-28T17:00:00.000Z', by: tech }], 'partial', 80)
  await asUser(owner)
  await db.query(`select data from public.void_invoice_payment('${org}', 'inv-resend', 'gone', 'Entered twice')`)
  await asUser(tech)
  const resent = await db.query<{ data: { payments: Array<{ id: string, voidedAt?: string }>, status: string, items: Array<{ cost?: number }> } }>(`
    select data from public.tech_record_invoice_payment(
      '${org}',
      'inv-resend',
      '{"payments":[{"id":"gone","method":"cash","amount":25,"at":"2026-12-28T17:00:00.000Z"}],"updatedAt":"1999-01-01T00:00:00.000Z"}'::jsonb,
      null
    )
  `)
  expect(resent.rows).toHaveLength(1)
  expect(resent.rows[0]!.data.payments).toHaveLength(1)
  expect(resent.rows[0]!.data.payments[0]).toMatchObject({ id: 'gone' })
  expect(resent.rows[0]!.data.payments[0]!.voidedAt).toBeTruthy()
  expect(resent.rows[0]!.data.status).toBe('unpaid')
  expect(JSON.stringify(resent.rows[0]!.data)).not.toMatch(/"cost"/)
})

it('keeps a concurrent new tech payment after the office voids another payment', async () => {
  await seedInvoice('inv-conc', [{ id: 'office', method: 'cash', amount: 30, at: '2026-12-28T17:00:00.000Z', by: owner }], 'partial', 90)
  await asUser(owner)
  await db.query(`select data from public.void_invoice_payment('${org}', 'inv-conc', 'office', 'Wrong amount')`)
  await asUser(tech)
  const paid = await db.query<{ data: { payments: Array<{ id: string, voidedAt?: string }>, status: string } }>(`
    select data from public.tech_record_invoice_payment(
      '${org}',
      'inv-conc',
      '{"payments":[{"id":"office","method":"cash","amount":30,"at":"2026-12-28T17:00:00.000Z"},{"id":"tech-new","method":"check","amount":20,"at":"2026-12-28T19:00:00.000Z"}],"updatedAt":"2026-12-28T19:00:00.000Z"}'::jsonb,
      null
    )
  `)
  expect(paid.rows[0]!.data.payments.map((p) => p.id).sort()).toEqual(['office', 'tech-new'])
  expect(paid.rows[0]!.data.payments.find((p) => p.id === 'office')?.voidedAt).toBeTruthy()
  expect(paid.rows[0]!.data.status).toBe('partial')
})

it('lets a tech add a new payment on an invoice that already has a voided payment', async () => {
  await seedInvoice('inv-after', [{
    id: 'old', method: 'cash', amount: 30, at: '2026-12-28T17:00:00.000Z', by: owner,
    voidedAt: '2026-12-28T18:00:00.000Z', voidedBy: owner, voidReason: 'Entered twice',
  }], 'unpaid', 90)
  await asUser(tech)
  const paid = await db.query<{ data: { payments: Array<{ id: string, voidedAt?: string }>, status: string } }>(`
    select data from public.tech_record_invoice_payment(
      '${org}',
      'inv-after',
      '{"payments":[{"id":"old","method":"cash","amount":30,"at":"2026-12-28T17:00:00.000Z","voidedAt":"2026-12-28T18:00:00.000Z","voidReason":"Entered twice"},{"id":"tech-later","method":"cash","amount":15,"at":"2026-12-28T19:00:00.000Z"}],"updatedAt":"2026-12-28T19:00:00.000Z"}'::jsonb,
      null
    )
  `)
  expect(paid.rows[0]!.data.payments.map((p) => p.id).sort()).toEqual(['old', 'tech-later'])
  expect(paid.rows[0]!.data.payments.find((p) => p.id === 'old')?.voidedAt).toBeTruthy()
  expect(paid.rows[0]!.data.status).toBe('partial')
})

it('rejects a tech void attempt on a live payment', async () => {
  await seedInvoice('inv-tech-void', [{ id: 'cash-2', method: 'cash', amount: 10, at: '2026-12-28T17:00:00.000Z', by: tech }], 'partial', 50)
  await asUser(tech)
  await expect(db.query(`
    select public.tech_record_invoice_payment(
      '${org}',
      'inv-tech-void',
      '{"payments":[{"id":"cash-2","method":"cash","amount":10,"at":"2026-12-28T17:00:00.000Z","voidedAt":"2026-12-28T18:00:00.000Z","voidReason":"tech void"}]}'::jsonb,
      null
    )
  `)).rejects.toThrow(/payment/)
})

it('rejects a caller with no membership because my_role is NULL-safe', async () => {
  const sql = readFileSync('supabase/migrations/20270102020000_void_invoice_payment.sql', 'utf8')
  expect(sql).toContain("coalesce(public.my_role(p_org_id), '') not in ('owner', 'admin')")
  await seedInvoice('inv-null-role', [{ id: 'cash-3', method: 'cash', amount: 10, at: '2026-12-28T17:00:00.000Z', by: owner }], 'partial', 50)
  const stranger = '66666666-6666-4666-8666-666666666666'
  await asUser(stranger)
  await expect(db.query(`select public.void_invoice_payment('${org}', 'inv-null-role', 'cash-3', 'Entered twice')`)).rejects.toThrow(/not authorized/)
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { payments: Array<{ id: string, voidedAt?: string }> } }>(`select data from public.invoices where id = 'inv-null-role'`)
  expect(stored.rows[0]!.data.payments[0]!.voidedAt).toBeUndefined()
})

it('rejects a tech void and a card void', async () => {
  await seedInvoice('inv-deny', [{ id: 'cash-1', method: 'cash', amount: 10, at: '2026-12-28T17:00:00.000Z', by: tech }], 'partial', 50)
  await asUser(tech)
  await expect(db.query(`select public.void_invoice_payment('${org}', 'inv-deny', 'cash-1', 'Entered twice')`)).rejects.toThrow(/not authorized/)
  await db.exec(`reset role`)
  await seedInvoice('inv-card', [{
    id: 'stripe_cs_1', method: 'card', amount: 50, at: '2026-12-28T17:00:00.000Z', by: 'stripe',
    stripe: { sessionId: 'cs_1', paymentIntentId: 'pi_1' },
  }], 'paid', 50)
  await asUser(owner)
  await expect(db.query(`select public.void_invoice_payment('${org}', 'inv-card', 'stripe_cs_1', 'Entered twice')`)).rejects.toThrow(/Stripe/)
})

it('refuses a direct office write that voids a card payment', async () => {
  const card = {
    id: 'stripe_cs_direct', method: 'card', amount: 50, at: '2026-12-28T17:00:00.000Z', by: 'stripe',
    stripe: { sessionId: 'cs_direct', paymentIntentId: 'pi_direct' },
  }
  await seedInvoice('inv-card-write', [card], 'paid', 50)
  await asUser(owner)
  await expect(db.query(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[{"id":"stripe_cs_direct","method":"card","amount":50,"at":"2026-12-28T17:00:00.000Z","by":"stripe","stripe":{"sessionId":"cs_direct","paymentIntentId":"pi_direct"},"voidedAt":"2026-12-28T18:00:00.000Z","voidReason":"Entered twice"}]'::jsonb)
    where id = 'inv-card-write'
  `)).rejects.toThrow(/Stripe/)
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { status: string, payments: Array<{ id: string, voidedAt?: string }> } }>(`select data from public.invoices where id = 'inv-card-write'`)
  expect(stored.rows[0]!.data.payments).toHaveLength(1)
  expect(stored.rows[0]!.data.payments[0]).toMatchObject({ id: 'stripe_cs_direct' })
  expect(stored.rows[0]!.data.payments[0]!.voidedAt).toBeUndefined()
  expect(stored.rows[0]!.data.status).toBe('paid')
})

it('keeps a live card payment when a stale owner save omits it', async () => {
  const card = {
    id: 'stripe_cs_stale', method: 'card', amount: 50, at: '2026-12-28T17:00:00.000Z', by: 'stripe',
    stripe: { sessionId: 'cs_stale', paymentIntentId: 'pi_stale' },
  }
  await seedInvoice('inv-card-stale', [card], 'paid', 50)
  await asUser(owner)
  await db.query(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[]'::jsonb)
    where id = 'inv-card-stale'
  `)
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { status: string, payments: Array<{ id: string, voidedAt?: string, amount: number }>, payment?: { amount: number } } }>(`select data from public.invoices where id = 'inv-card-stale'`)
  expect(stored.rows[0]!.data.payments).toHaveLength(1)
  expect(stored.rows[0]!.data.payments[0]).toMatchObject({ id: 'stripe_cs_stale', amount: 50 })
  expect(stored.rows[0]!.data.payments[0]!.voidedAt).toBeUndefined()
  expect(stored.rows[0]!.data.status).toBe('paid')
  expect(stored.rows[0]!.data.payment?.amount).toBe(50)
})

it('still lets an office upsert void a cash payment and record a Stripe card payment', async () => {
  await seedInvoice('inv-cash-write', [{ id: 'cash-direct', method: 'cash', amount: 40, at: '2026-12-28T17:00:00.000Z', by: owner }], 'partial', 80)
  await asUser(owner)
  await db.query(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[{"id":"cash-direct","method":"cash","amount":40,"at":"2026-12-28T17:00:00.000Z","by":"${owner}","voidedAt":"2026-12-28T18:00:00.000Z","voidReason":"Entered twice"}]'::jsonb)
    where id = 'inv-cash-write'
  `)
  await db.exec(`reset role`)
  const voided = await db.query<{ data: { status: string, payments: Array<{ id: string, voidedAt?: string }> } }>(`select data from public.invoices where id = 'inv-cash-write'`)
  expect(voided.rows[0]!.data.payments[0]!.voidedAt).toBeTruthy()
  expect(voided.rows[0]!.data.status).toBe('unpaid')

  await seedInvoice('inv-stripe-add', [], 'unpaid', 50)
  await asUser(owner)
  await db.query(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[{"id":"stripe_cs_new","method":"card","amount":50,"at":"2026-12-28T19:00:00.000Z","by":"stripe","stripe":{"sessionId":"cs_new","paymentIntentId":"pi_new"}}]'::jsonb)
    where id = 'inv-stripe-add'
  `)
  await db.exec(`reset role`)
  const paid = await db.query<{ data: { status: string, payments: Array<{ id: string, voidedAt?: string }> } }>(`select data from public.invoices where id = 'inv-stripe-add'`)
  expect(paid.rows[0]!.data.status).toBe('paid')
  expect(paid.rows[0]!.data.payments[0]).toMatchObject({ id: 'stripe_cs_new' })
  expect(paid.rows[0]!.data.payments[0]!.voidedAt).toBeUndefined()
})

it('does not let a stale office save unvoid a payment', async () => {
  await seedInvoice('inv-stale', [{ id: 'p1', method: 'cash', amount: 40, at: '2026-12-28T17:00:00.000Z', by: owner }], 'partial', 40)
  await asUser(owner)
  await db.query(`select data from public.void_invoice_payment('${org}', 'inv-stale', 'p1', 'Entered twice')`)
  await db.exec(`
    update public.invoices
    set data = jsonb_set(data, '{payments}', '[{"id":"p1","method":"cash","amount":40,"at":"2026-12-28T17:00:00.000Z","by":"${owner}"}]'::jsonb)
    where id = 'inv-stale'
  `)
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { status: string, payments: Array<{ voidedAt?: string }> } }>(`select data from public.invoices where id = 'inv-stale'`)
  expect(stored.rows[0]!.data.payments[0]!.voidedAt).toBeTruthy()
  expect(stored.rows[0]!.data.status).toBe('unpaid')
})
