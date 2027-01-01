// Review fixes: warranty guard runs after the tech rebuild, and an unnamed
// sold line still registers. Scratch Postgres only.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const org = '11111111-1111-4111-8111-111111111111'
const owner = '33333333-3333-4333-8333-333333333333'
const tech = '22222222-2222-4222-8222-222222222222'

const migrations = [
  'supabase/migrations/20270101010000_bug_bash_customer_warranty_roles.sql',
  'supabase/migrations/20270101020000_bug_bash_warranty_guard_roles.sql',
  'supabase/migrations/20270101030000_bug_bash_review_fixes.sql',
].map((path) => readFileSync(path, 'utf8')).join('\n')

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
    create table public.quotes (
      org_id uuid not null, id text not null, data jsonb not null,
      deleted boolean not null default false, primary key (org_id, id)
    );
    create or replace function public.warranty_months_from_text(p_text text)
    returns jsonb language sql immutable as $$ select null::jsonb $$;
    create or replace function public.warranty_line_categories(p_line jsonb)
    returns text[] language sql immutable as $$
      select case
        when position('spring' in lower(coalesce(p_line ->> 'name', ''))) > 0
          or coalesce(p_line ->> 'catalogId', '') like 'spr-%' then array['springs']
        when position('cable' in lower(coalesce(p_line ->> 'name', ''))) > 0 then array['cables']
        else array[]::text[] end
    $$;
    create or replace function public.warranty_add_months(p_start date, p_months integer)
    returns date language sql immutable as $$ select (p_start + (p_months || ' months')::interval)::date $$;
    create or replace function public.warranty_component_strength(p_component jsonb)
    returns integer language sql immutable as $$ select coalesce((p_component ->> 'termMonths')::integer, 0) $$;
    -- Same role as the live trigger: a tech insert is replaced with a rebuilt row.
    create or replace function public.warranty_guard_tech_write()
    returns trigger language plpgsql as $$
    begin
      if public.my_role(new.org_id) is distinct from 'tech' then
        return new;
      end if;
      if tg_op = 'INSERT' then
        new.data := jsonb_build_object(
          'startDate', '2026-12-04',
          'components', jsonb_build_array(jsonb_build_object(
            'key', 'springs', 'category', 'springs', 'label', 'Springs',
            'termMonths', 24, 'lifetime', false, 'expiresAt', '2028-12-04', 'coverage', 'covered'
          ))
        );
      end if;
      return new;
    end
    $$;
    create trigger warranty_guard_tech_write
      before insert or update on public.warranties
      for each row execute function public.warranty_guard_tech_write();
    grant usage on schema public, auth to authenticated;
    grant select on public.members to authenticated;
    grant select, insert, update on public.customers, public.warranties, public.catalog_items, public.quotes to authenticated;
    grant execute on function public.my_role(uuid) to authenticated;
    grant execute on function auth.uid() to authenticated;
  `)
  await db.exec(migrations)
  await db.exec(`
    alter table public.warranties enable row level security;
    create policy "members read warranties" on public.warranties
      for select to authenticated using (public.my_role(org_id) is not null);
    create policy "owners admins add warranties" on public.warranties
      for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
    create policy "techs add warranties" on public.warranties
      for insert to authenticated with check (public.my_role(org_id) = 'tech');
  `)
}, 30000)

afterAll(async () => { await db.close() })

it('fires the warranty guard after the tech rebuild trigger', async () => {
  const triggers = await db.query<{ tgname: string }>(`
    select tgname from pg_trigger
    where tgrelid = 'public.warranties'::regclass and not tgisinternal
    order by tgname
  `)
  expect(triggers.rows.map((r) => r.tgname)).toEqual(['warranty_guard_tech_write', 'zz_guard_warranty_write'])
})

it('lets a tech insert succeed when the rebuild produces a valid row, and still rejects a bad owner insert', async () => {
  await asUser(tech)
  await db.exec(`set role authenticated`)
  await db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-tech', '{"startDate":"","components":[{"label":""}]}'::jsonb)
  `)
  await db.exec(`reset role`)
  const stored = await db.query<{ data: { startDate: string, components: Array<{ label: string }> } }>(
    `select data from public.warranties where id = 'w-tech'`,
  )
  expect(stored.rows[0]!.data.startDate).toBe('2026-12-04')
  expect(stored.rows[0]!.data.components[0]!.label).toBe('Springs')

  await asUser(owner)
  await db.exec(`set role authenticated`)
  await expect(db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-owner-bad', '{"startDate":"","components":[{"key":"springs","category":"springs","label":"Springs","termMonths":24,"lifetime":false,"coverage":"covered"}]}'::jsonb)
  `)).rejects.toThrow(/start date/)
  await db.exec(`
    insert into public.warranties (org_id, id, data)
    values ('${org}', 'w-owner-ok', '{"startDate":"2026-12-04","components":[{"key":"springs","category":"springs","label":"Springs","termMonths":24,"lifetime":false,"expiresAt":"2028-12-04","coverage":"covered"}]}'::jsonb)
  `)
  await db.exec(`reset role`)
  const ownerRow = await db.query(`select id from public.warranties where id = 'w-owner-ok'`)
  expect(ownerRow.rows).toHaveLength(1)
})

it('registers an unnamed sold line with the category label, and a negative term as no coverage', async () => {
  const built = await db.query<{ warranty_components_for_job: { components: Array<{ label: string, coverage: string, termMonths: number }> } }>(`
    select public.warranty_components_for_job(
      '${org}'::uuid,
      '{"items":[{"name":"","catalogId":"spr-1","qty":1,"warrantyMonths":24},{"name":"Lift Cables","qty":1,"warrantyMonths":-4}]}'::jsonb,
      '2026-12-04'::date
    ) as warranty_components_for_job
  `)
  const components = built.rows[0]!.warranty_components_for_job.components
  expect(components.find((c) => c.label === 'Springs')).toMatchObject({ coverage: 'covered', termMonths: 24 })
  expect(components.find((c) => c.label === 'Lift Cables')).toMatchObject({ coverage: 'none', termMonths: 0 })
})
