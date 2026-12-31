import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { parseHcpCustomers } from '../../app/utils/hcpImport/customers'

const csv = `ID,First Name,Phone,Email,Unknown,City_2
A,Ada,+1 202 555 0101,ADA@example.invalid,x,
A,Duplicate,,,,
C,Phone,2025550101,,,
C,Repeated ID,,,,
,Email,,ada@example.invalid,,
,Name only,,,,
B,Bob,,,,`
const file = parseHcpCustomers(csv)

it('reports unknown headers separately from numbered address fields', () => {
  expect(file.unknownColumns).toEqual(['Unknown'])
})

async function setup() {
  const db = new PGlite()
  const a = '00000000-0000-0000-0000-000000000001'
  const b = '00000000-0000-0000-0000-000000000002'
  const migration = (name: string) => readFileSync('supabase/migrations/' + name + '.sql', 'utf8')
  await db.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create table auth.users(id uuid primary key);
    insert into auth.users values ('${a}'), ('${b}');
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$;
    grant usage on schema auth to authenticated;
    create table organizations(id uuid primary key);
    insert into organizations values ('${a}'), ('${b}');
    create table members(org_id uuid, user_id uuid, active boolean, role text, created_at int);
    insert into members values ('${a}','${a}',true,'owner',1), ('${b}','${b}',true,'admin',1);
    create function my_role(uuid) returns text language sql as $$select role from public.members where org_id=$1 and user_id=auth.uid() and active$$;
    ${migration('20261201090000_customers')}
    ${migration('20261214170000_hcp_customers')}
    create table quotes(org_id uuid, id text, data jsonb, deleted boolean default false);
    create table jobs(org_id uuid, id text, data jsonb, deleted boolean default false);
    create table invoices(org_id uuid, id text, data jsonb, deleted boolean default false);
    create table equipment(org_id uuid, id text, data jsonb, deleted boolean default false);
    create table photos(org_id uuid, id text, data jsonb, deleted boolean default false);
    create table warranties(org_id uuid, id text, data jsonb, deleted boolean default false);
    ${migration('20261231170000_hcp_import_hardening')}
    ${migration('20261231180000_hcp_import_review')}
    ${migration('20261231190000_hcp_import_landline_undo')}
    grant select on members to authenticated;
    grant select, insert, update on customers to authenticated;
    grant select on quotes, jobs, invoices, equipment, photos, warranties to authenticated;
    set role authenticated;
    set test.uid = '${a}';
  `)
  return { db, a, b }
}

it('plans and commits once, with owner, stale preview and tenant checks under RLS', async () => {
  const { db, a, b } = await setup()
  try {
    async function run(token: string | null = null) {
      const result = await db.query<{ plan: { token: string, batch: string, duplicates: unknown[] } }>(
        'select import_hcp_customers($1,$2) plan', [JSON.stringify(file.customers), token])
      return result.rows[0]!.plan
    }
    const preview = await run()
    expect(preview).toMatchObject({ added: 3, matched: 3, skipped: 1, batch: null })
    expect(preview.duplicates.length).toBe(3)
    expect((await db.query('select * from customers')).rows).toHaveLength(0)
    const confirmed = await run(preview.token)
    expect(confirmed.batch).toBeTruthy()
    await expect(run(preview.token)).rejects.toThrow('Preview')
    const repeat = await run()
    expect(await run(repeat.token)).toMatchObject({ added: 0, matched: 6, skipped: 1 })
    await db.exec(`set test.uid = '${b}'`)
    await expect(run()).rejects.toThrow('owners')
    await db.exec("reset role; update members set role='owner'; set role authenticated")
    expect((await db.query('select * from customers')).rows).toHaveLength(0)
    await expect(run(preview.token)).rejects.toThrow('Preview')
    expect(await run()).toMatchObject({ added: 3 })
    await db.exec('reset role')
    expect((await db.query('select org_id, hcp_batch_id from customers')).rows)
      .toEqual(Array(3).fill({ org_id: a, hcp_batch_id: confirmed.batch }))
  } finally {
    await db.close()
  }
}, 30000)

it('undoes the latest customer batch, skips edited or linked rows, and logs the undo', async () => {
  const { db } = await setup()
  try {
    const preview = (await db.query<{ plan: { token: string } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(file.customers), null])).rows[0]!.plan
    const confirmed = (await db.query<{ plan: { batch: string } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(file.customers), preview.token])).rows[0]!.plan
    const rows = (await db.query<{ id: string, data: { name: string } }>('select id, data from customers where not deleted')).rows
    expect(rows).toHaveLength(3)
    const edited = rows[0]!
    await db.exec('reset role')
    await db.query(`update customers set data = data || '{"notes":"changed"}'::jsonb, updated_at = created_at + interval '1 second' where id = $1`, [edited.id])
    await db.exec(`set role authenticated; set test.uid = '00000000-0000-0000-0000-000000000001'`)
    const undo = (await db.query<{ undo: { removed: number, skipped: { id: string, reason: string }[] } }>(
      'select undo_hcp_customers($1) undo', [confirmed.batch])).rows[0]!.undo
    expect(undo.removed).toBe(2)
    expect(undo.skipped).toEqual([expect.objectContaining({ id: edited.id, reason: 'edited' })])
    const live = (await db.query<{ id: string }>('select id from customers where not deleted')).rows
    expect(live.map(r => r.id)).toEqual([edited.id])
    await db.exec('reset role')
    const log = (await db.query<{ action: string }>(`select action from hcp_import_log order by created_at`)).rows
    expect(log.map(r => r.action)).toEqual(['import', 'undo'])
    const gone = (await db.query<{ updated_at: string, created_at: string }>(
      'select created_at, updated_at from customers where deleted')).rows
    expect(gone).toHaveLength(2)
    expect(new Date(gone[0]!.updated_at).getTime()).toBeGreaterThan(new Date(gone[0]!.created_at).getTime())
    await db.exec(`set role authenticated; set test.uid = '00000000-0000-0000-0000-000000000001'`)
    await expect(db.query('select undo_hcp_customers($1)', [confirmed.batch])).rejects.toThrow('already undone')
    const latest = (await db.query<{ latest: unknown }>('select latest_hcp_customer_batch() latest')).rows[0]!.latest
    expect(latest).toBeNull()
  } finally {
    await db.close()
  }
}, 30000)

it('imports two customers who share a work phone and lists them as possible duplicates', async () => {
  const { db } = await setup()
  const shared = parseHcpCustomers(`ID,First Name,Last Name,Mobile Number,Work Number,Email
W1,Pat,One,2025550201,2025550299,pat.one@example.invalid
W2,Pat,Two,2025550202,2025550299,pat.two@example.invalid
`)
  try {
    expect(shared.customers).toHaveLength(2)
    expect(shared.customers[0]!.workPhone).toBe(shared.customers[1]!.workPhone)
    const preview = (await db.query<{ plan: { added: number, matched: number, token: string, possibleDuplicates: { name: string }[] } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(shared.customers), null])).rows[0]!.plan
    expect(preview).toMatchObject({ added: 2, matched: 0 })
    expect(preview.possibleDuplicates.map(r => r.name)).toEqual(['Pat Two'])
    const confirmed = (await db.query<{ plan: { added: number, batch: string } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(shared.customers), preview.token])).rows[0]!.plan
    expect(confirmed.added).toBe(2)
    expect((await db.query('select id from customers where not deleted')).rows).toHaveLength(2)
  } finally {
    await db.close()
  }
}, 30000)

it('imports both home-only customers who share a landline, then skips the same name on re-import', async () => {
  const { db } = await setup()
  const landline = parseHcpCustomers(`ID,First Name,Last Name,Home Number
H1,Ann,Home,2025550301
H2,Bea,Home,2025550301
`)
  const again = parseHcpCustomers(`First Name,Last Name,Home Number
Ann,Home,2025550301
`)
  try {
    expect(landline.customers.map(c => c.phone)).toEqual(['+12025550301', '+12025550301'])
    const preview = (await db.query<{ plan: { added: number, matched: number, token: string, possibleDuplicates: { name: string }[] } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(landline.customers), null])).rows[0]!.plan
    expect(preview).toMatchObject({ added: 2, matched: 0 })
    expect(preview.possibleDuplicates.map(r => r.name)).toEqual(['Bea Home'])
    await db.query('select import_hcp_customers($1,$2)', [JSON.stringify(landline.customers), preview.token])
    expect((await db.query('select id from customers where not deleted')).rows).toHaveLength(2)

    const existing = (await db.query<{ plan: { added: number, matched: number, possibleDuplicates: unknown[] } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(parseHcpCustomers(`ID,First Name,Last Name,Home Number
H3,Cal,Home,2025550301
`).customers), null])).rows[0]!.plan
    expect(existing).toMatchObject({ added: 1, matched: 0 })
    expect(existing.possibleDuplicates).toHaveLength(1)

    const reimport = (await db.query<{ plan: { added: number, matched: number } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(again.customers), null])).rows[0]!.plan
    expect(reimport).toMatchObject({ added: 0, matched: 1 })
  } finally {
    await db.close()
  }
}, 30000)

it('keeps undo on the previous import after a confirm that adds nobody', async () => {
  const { db } = await setup()
  try {
    const first = parseHcpCustomers(`ID,First Name,Mobile Number
U1,Undo Keep,2025550401
`)
    const preview = (await db.query<{ plan: { token: string } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(first.customers), null])).rows[0]!.plan
    const confirmed = (await db.query<{ plan: { batch: string } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(first.customers), preview.token])).rows[0]!.plan
    expect(confirmed.batch).toBeTruthy()

    const repeat = (await db.query<{ plan: { token: string, added: number } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(first.customers), null])).rows[0]!.plan
    expect(repeat.added).toBe(0)
    const empty = (await db.query<{ plan: { batch: string | null, added: number } }>(
      'select import_hcp_customers($1,$2) plan', [JSON.stringify(first.customers), repeat.token])).rows[0]!.plan
    expect(empty).toMatchObject({ added: 0, batch: null })

    const latest = (await db.query<{ latest: { batch: string } }>('select latest_hcp_customer_batch() latest')).rows[0]!.latest
    expect(latest.batch).toBe(confirmed.batch)
    const undo = (await db.query<{ undo: { removed: number, batch: string } }>(
      'select undo_hcp_customers($1) undo', [confirmed.batch])).rows[0]!.undo
    expect(undo).toMatchObject({ removed: 1, batch: confirmed.batch })
  } finally {
    await db.close()
  }
}, 30000)
