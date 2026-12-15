// Runs public.bootstrap_org (#305) on a scratch Postgres with the real init
// migration (tables, RLS policies) applied. Skipped unless
// BOOTSTRAP_TEST_DATABASE_URL is set (point it at a throwaway database,
// never dev or production data).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { starterCatalog, starterSettings, starterTemplates } from '../../app/utils/starter'

const url = process.env.BOOTSTRAP_TEST_DATABASE_URL
const dir = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations')
const sqlPath = join(dir, '20261212140000_bootstrap_org.sql')

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const harness = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$;
  drop schema if exists public cascade; create schema public;
  drop schema if exists auth cascade; create schema auth;
  grant usage on schema public, auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to public;
`

describe.skipIf(!url)('bootstrap_org on Postgres', () => {
  const client = new Client({ connectionString: url })
  const catalog = starterCatalog()
  const args = (user: string, name = '  Acme Doors  ') => [
    user, `${user.slice(0, 4)}@example.com`, name, JSON.stringify(starterSettings()),
    JSON.stringify(catalog), JSON.stringify(starterTemplates(catalog)),
  ]
  const boot = (user: string, name?: string) =>
    client.query('select public.bootstrap_org_with_welcome($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb) as r', args(user, name)).then((r) => r.rows[0].r as { org_id: string, created: boolean })
  const count = async (sql: string, p: unknown[] = []) => Number((await client.query(sql, p)).rows[0].n)

  beforeAll(async () => {
    await client.connect()
    await client.query(harness)
    await client.query(readFileSync(join(dir, '20261130120000_init.sql'), 'utf8'))
    await client.query(readFileSync(sqlPath, 'utf8'))
    await client.query(readFileSync(join(dir, '20261203140000_qa_sandbox.sql'), 'utf8'))
    await client.query(readFileSync(join(dir, '20261214140000_owner_welcome.sql'), 'utf8'))
    await client.query(`insert into auth.users (id, email) values ($1,'a@example.com'), ($2,'b@example.com')`, [A, B])
  }, 30_000)
  afterAll(async () => { await client.end() })

  it('creates one org, one owner and one seed; trims the name; marks onboarded', async () => {
    const r = await boot(A)
    expect(r.created).toBe(true)
    const org = (await client.query('select name, settings from public.organizations where id = $1', [r.org_id])).rows[0]
    expect(org.name).toBe('Acme Doors')
    expect(org.settings.onboardedAt).toBeTruthy()
    expect(org.settings.phone).toBe('')
    expect(await count(`select count(*) n from public.members where org_id = $1 and role = 'owner' and user_id = $2`, [r.org_id, A])).toBe(1)
    expect(await count('select count(*) n from public.catalog_items where org_id = $1', [r.org_id])).toBe(catalog.length)
    expect(await count('select count(*) n from public.templates where org_id = $1', [r.org_id])).toBe(2)
  })

  it('is idempotent: a second call returns the same org and creates nothing', async () => {
    const first = await boot(A)
    const again = await boot(A, 'Another Name')
    expect(again).toEqual({ org_id: first.org_id, created: false })
    expect(await count('select count(*) n from public.organizations')).toBe(1)
    expect(await count('select count(*) n from public.catalog_items')).toBe(catalog.length)
  })

  it('rejects bad names', async () => {
    await expect(boot(B, '   ')).rejects.toThrow(/company name/)
    await expect(boot(B, 'x'.repeat(81))).rejects.toThrow(/company name/)
    expect(await count('select count(*) n from public.organizations')).toBe(1)
  })

  it('cannot be executed by anon or authenticated', async () => {
    for (const role of ['anon', 'authenticated']) {
      await client.query(`set role ${role}`)
      try {
        await expect(client.query('select public.bootstrap_org($1,$2,$3,$4::jsonb)', [B, 'b@example.com', 'Evil', '{}'])).rejects.toThrow(/permission denied/)
      } finally { await client.query('reset role') }
    }
  })

  it('two bootstrapped orgs cannot read each other', async () => {
    const a = await boot(A)
    const b = await boot(B, 'Other Co')
    expect(b.org_id).not.toBe(a.org_id)
    await client.query(`insert into public.quotes (org_id, id, data) values ($1,'q-b','{"status":"draft"}'::jsonb)`, [b.org_id])
    await client.query('set role authenticated')
    try {
      await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [A])
      for (const t of ['quotes', 'catalog_items', 'templates', 'members']) {
        expect(await count(`select count(*) n from public.${t} where org_id = $1`, [b.org_id])).toBe(0)
      }
      expect(await count('select count(*) n from public.catalog_items where org_id = $1', [a.org_id])).toBe(catalog.length)
      expect(await count('select count(*) n from public.organizations')).toBe(1)
    } finally {
      await client.query('reset role')
      await client.query(`select set_config('request.jwt.claim.sub', '', false)`)
    }
  })

  it('only welcomes the creator after completion, once, outside Sandbox', async () => {
    const { org_id: id } = await boot(A)
    const claim = async (user: string) => (await client.query(
      'select public.claim_owner_welcome($1,$2) as ok', [id, user],
    )).rows[0].ok
    expect(await claim(A)).toBe(false)
    await client.query(`update organizations set qa_sandbox=true, settings='{"onboarding":{"finished":true}}' where id=$1`, [id])
    expect(await claim(A)).toBe(false)
    await client.query('update organizations set qa_sandbox=false where id=$1', [id])
    expect(await claim(B)).toBe(false)
    expect(await claim(A)).toBe(true)
    expect(await claim(A)).toBe(false)
    await client.query("update owner_welcomes set last_attempt_at=now()-interval '2 minutes', sent_at=now() where org_id=$1", [id])
    await boot(A)
    expect(await claim(A)).toBe(false)
  })
})
