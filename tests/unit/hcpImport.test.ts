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

it('plans and commits once, with owner, stale preview and tenant checks under RLS', async () => {
  const db = new PGlite()
  const a = '00000000-0000-0000-0000-000000000001'
  const b = '00000000-0000-0000-0000-000000000002'
  const migration = (name: string) => readFileSync('supabase/migrations/' + name + '.sql', 'utf8')
  try {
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
      grant select on members to authenticated;
      grant select, insert on customers to authenticated;
      set role authenticated;
      set test.uid = '${a}';
    `)
    async function run(token: string | null = null) {
      const result = await db.query<{ plan: { token: string, batch: string } }>(
        'select import_hcp_customers($1,$2) plan', [JSON.stringify(file.customers), token])
      return result.rows[0]!.plan
    }
    const preview = await run()
    expect(preview).toMatchObject({ added: 2, matched: 4, skipped: 1, batch: null })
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
    expect(await run()).toMatchObject({ added: 2 })
    await db.exec('reset role')
    expect((await db.query('select org_id, hcp_batch_id from customers')).rows)
      .toEqual(Array(2).fill({ org_id: a, hcp_batch_id: confirmed.batch }))
  } finally {
    await db.close()
  }
}, 30000)
