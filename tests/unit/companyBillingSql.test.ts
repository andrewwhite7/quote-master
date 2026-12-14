// An authenticated signup must be able to insert a company. The billing
// trigger is security definer, so the billing row is created even though
// that role cannot insert into company_billing itself.
// Skipped unless WARRANTY_TEST_DATABASE_URL is set (CI provides one).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const url = process.env.WARRANTY_TEST_DATABASE_URL
const migrationPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261212130000_company_billing.sql')
const database = 'billing_signup_test'

function withDatabase(connectionString: string, name: string) {
  const next = new URL(connectionString)
  next.pathname = `/${name}`
  return next.toString()
}

const harness = `
create extension if not exists pgcrypto;

do $$ begin
  create role anon nologin;
exception when duplicate_object then null;
end $$;
do $$ begin
  create role authenticated nologin;
exception when duplicate_object then null;
end $$;
do $$ begin
  create role service_role nologin;
exception when duplicate_object then null;
end $$;
grant anon, authenticated, service_role to current_user;

create function public.touch_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- The billing read policy calls this. Signup does not, but the migration
-- creates the policy, so the function has to exist.
create function public.my_role(org uuid)
returns text
language sql stable security definer
set search_path = public
as $$ select null::text $$;

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null
);
`

describe.skipIf(!url)('company billing row on signup', () => {
  const admin = new Client({ connectionString: url })
  const client = new Client({ connectionString: url ? withDatabase(url, database) : undefined })

  beforeAll(async () => {
    await admin.connect()
    await admin.query(`drop database if exists ${database} with (force)`)
    await admin.query(`create database ${database}`)
    await client.connect()
    await client.query(harness)
    // A company that already exists when the migration runs is comped.
    await client.query(`insert into public.organizations (id, name) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Already here')`)
    await client.query(readFileSync(migrationPath, 'utf8'))
    await client.query(readFileSync(join(dirname(migrationPath), '20261214120000_comp_codes.sql'), 'utf8'))
    // Signup is allowed to create a company. It is not allowed to write billing.
    await client.query(`
      grant usage on schema public to authenticated;
      grant select, insert on public.organizations to authenticated;
      alter table public.organizations enable row level security;
      create policy "signup creates a company" on public.organizations
        for insert to authenticated with check (true);
    `)
  }, 30_000)

  afterAll(async () => {
    await client.end().catch(() => {})
    await admin.query(`drop database if exists ${database} with (force)`).catch(() => {})
    await admin.end().catch(() => {})
  })

  it('defines the trigger as security definer with a fixed search_path', async () => {
    const { rows } = await client.query(`
      select prosecdef, proconfig
      from pg_proc
      where proname = 'ensure_company_billing' and pronamespace = 'public'::regnamespace
    `)
    expect(rows).toHaveLength(1)
    expect(rows[0].prosecdef).toBe(true)
    expect(rows[0].proconfig).toEqual(expect.arrayContaining(['search_path=public']))
  })

  it('lets an authenticated user create a company and get an un-comped billing row', async () => {
    await client.query('set role authenticated')
    const created = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    try {
      await client.query(`insert into public.organizations (id, name) values ($1, 'New signup')`, [created])
    } finally {
      await client.query('reset role')
    }

    const { rows } = await client.query(
      `select comped, had_subscription, status, stripe_customer_id, stripe_subscription_id
       from public.company_billing where org_id = $1`,
      [created],
    )
    expect(rows).toEqual([{
      comped: false,
      had_subscription: false,
      status: null,
      stripe_customer_id: null,
      stripe_subscription_id: null,
    }])

    const existing = await client.query(
      `select comped from public.company_billing where org_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`,
    )
    expect(existing.rows[0].comped).toBe(true)
  })

  it('stores a second subscription write in the same second', async () => {
    const orgId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const at = '2026-06-01T00:00:00Z'
    await client.query(`insert into public.organizations (id, name) values ($1, 'Same second')`, [orgId])
    const write = (status: string, eventAt: string) => client.query(
      `select public.apply_company_billing($1, 'cus_1', 'sub_1', $2, null, null, null, true, $3, false)`,
      [orgId, status, eventAt],
    )
    await write('past_due', at)
    await write('canceled', at)
    const same = await client.query(`select status from public.company_billing where org_id = $1`, [orgId])
    expect(same.rows[0].status).toBe('canceled')

    await write('past_due', '2026-06-02T00:00:00Z')
    await write('canceled', '2026-05-01T00:00:00Z')
    const older = await client.query(`select status from public.company_billing where org_id = $1`, [orgId])
    expect(older.rows[0].status).toBe('canceled')

    const def = await client.query(`select pg_get_functiondef(oid) as src from pg_proc where proname = 'apply_company_billing'`)
    expect(def.rows[0].src).not.toMatch(/status_event_at\s*</)
  })

  it('ignores a canceled event for an older subscription after a new one is active', async () => {
    const orgId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    await client.query(`insert into public.organizations (id, name) values ($1, 'Resubscribed')`, [orgId])
    const write = (sub: string, status: string, created: string) => client.query(
      `select public.apply_company_billing($1, 'cus_resub', $2, $3, null, null, null, true, $4, false, $4) as result`,
      [orgId, sub, status, created],
    )
    expect((await write('sub_new', 'active', '2026-07-01T00:00:00Z')).rows[0].result).toBe('updated')
    expect((await write('sub_old', 'canceled', '2026-06-01T00:00:00Z')).rows[0].result).toBe('skipped')
    const { rows } = await client.query(`select status, stripe_subscription_id from public.company_billing where org_id = $1`, [orgId])
    expect(rows[0]).toEqual({ status: 'active', stripe_subscription_id: 'sub_new' })
  })

  it('applies a new subscription when the stored one has ended', async () => {
    const orgId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    await client.query(`insert into public.organizations (id, name) values ($1, 'Canceled then new')`, [orgId])
    const write = (sub: string, status: string, created: string) => client.query(
      `select public.apply_company_billing($1, 'cus_replace', $2, $3, null, null, null, true, $4, false, $4) as result`,
      [orgId, sub, status, created],
    )
    expect((await write('sub_ended', 'canceled', '2026-06-01T00:00:00Z')).rows[0].result).toBe('updated')
    expect((await write('sub_next', 'active', '2026-07-01T00:00:00Z')).rows[0].result).toBe('updated')
    const { rows } = await client.query(`select status, stripe_subscription_id from public.company_billing where org_id = $1`, [orgId])
    expect(rows[0]).toEqual({ status: 'active', stripe_subscription_id: 'sub_next' })
  })

  it('does not let anon or authenticated call the billing write', async () => {
    const { rows } = await client.query(`
      select
        has_function_privilege('anon', p.oid, 'execute') as anon_apply,
        has_function_privilege('authenticated', p.oid, 'execute') as auth_apply,
        has_function_privilege('service_role', p.oid, 'execute') as svc_apply,
        has_function_privilege('anon', e.oid, 'execute') as anon_ensure,
        has_function_privilege('authenticated', e.oid, 'execute') as auth_ensure
      from pg_proc p, pg_proc e
      where p.proname = 'apply_company_billing' and p.pronamespace = 'public'::regnamespace
        and e.proname = 'ensure_company_billing' and e.pronamespace = 'public'::regnamespace
    `)
    expect(rows[0]).toEqual({
      anon_apply: false,
      auth_apply: false,
      svc_apply: true,
      anon_ensure: false,
      auth_ensure: true,
    })
  })

  it('lets members read billing and nothing else', async () => {
    const { rows } = await client.query(`
      select
        has_table_privilege('authenticated', 'public.company_billing', 'select') as sel,
        has_table_privilege('authenticated', 'public.company_billing', 'insert') as ins,
        has_table_privilege('authenticated', 'public.company_billing', 'update') as upd,
        has_table_privilege('authenticated', 'public.company_billing', 'delete') as del,
        has_table_privilege('authenticated', 'public.company_billing', 'truncate') as trunc,
        has_table_privilege('anon', 'public.company_billing', 'select') as anon_sel,
        has_table_privilege('anon', 'public.company_billing', 'truncate') as anon_trunc
    `)
    expect(rows[0]).toEqual({ sel: true, ins: false, upd: false, del: false, trunc: false, anon_sel: false, anon_trunc: false })
  })

  it('rejects a direct billing insert from an authenticated user', async () => {
    await client.query('set role authenticated')
    try {
      await expect(client.query(
        `insert into public.company_billing (org_id) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')`,
      )).rejects.toThrow(/permission denied|row-level security/i)
    } finally {
      await client.query('reset role')
    }
  })

  async function company() {
    const { rows } = await client.query("insert into organizations(name) values ('Sandbox') returning id")
    return rows[0].id as string
  }

  async function redeem(org: string, code: string, user = org, db = client) {
    const { rows } = await db.query('select redeem_comp_code($1,$2,$3) as result', [org, user, code])
    return rows[0].result
  }

  it('rejects unknown and expired codes without comping the company', async () => {
    const org = await company()
    const { rows } = await client.query("insert into comp_codes(note, expires_at) values ('Expired', now()) returning code")
    expect(await redeem(org, 'unknown-code')).toBe('invalid')
    expect(await redeem(org, rows[0].code)).toBe('invalid')
    expect((await client.query('select comped from company_billing where org_id=$1', [org])).rows[0].comped).toBe(false)
  })

  it('allows one concurrent winner and refuses other-company and same-company reuse even after revocation', async () => {
    const orgs = [await company(), await company()]
    const { rows: [{ code }] } = await client.query("insert into comp_codes(note) values ('Race') returning code")
    const other = new Client({ connectionString: withDatabase(url!, database) })
    await other.connect()
    try {
      const results = await Promise.all([redeem(orgs[0], code), redeem(orgs[1], code.toUpperCase(), orgs[1], other)])
      expect([...results].sort()).toEqual(['invalid', 'redeemed'])
      const winner = orgs[results.indexOf('redeemed')]
      const loser = orgs[results.indexOf('invalid')]
      expect(await redeem(loser, code)).toBe('invalid')
      expect(await redeem(winner, code)).toBe('invalid')
      const enrolled = await client.query('select org_id from company_billing where org_id = any($1) and comped', [orgs])
      expect(enrolled.rows).toEqual([{ org_id: winner }])
      const trial = await client.query(`
        update company_billing set comped=false, had_subscription=true, trial_end=now()-interval '1 day'
        where org_id=$1 returning extract(epoch from comp_trial_end - now())::int as seconds`, [winner])
      expect(trial.rows[0].seconds).toBe(14 * 86400)
      expect(await redeem(winner, code)).toBe('invalid')
      const spent = await client.query('select redeemed_count, redeemed_org_id from comp_codes where code=$1', [code])
      expect(spent.rows).toEqual([{ redeemed_count: 1, redeemed_org_id: winner }])
    } finally {
      await other.end()
    }
  })

  it('limits both the company and the user across companies', async () => {
    const org = await company()
    const other = await company()
    for (let i = 0; i < 5; i++) expect(await redeem(org, 'unknown-code')).toBe('invalid')
    expect(await redeem(org, 'unknown-code', other)).toBe('limited')
    expect(await redeem(other, 'unknown-code', org)).toBe('limited')
  })

  it('keeps codes and redemption private from clients', async () => {
    for (const role of ['anon', 'authenticated']) {
      const { rows } = await client.query(`select has_table_privilege($1,'comp_codes','select') as readable,
        has_function_privilege($1,'redeem_comp_code(uuid,uuid,text)','execute') as callable`, [role])
      expect(rows[0]).toEqual({ readable: false, callable: false })
    }
  })
})
