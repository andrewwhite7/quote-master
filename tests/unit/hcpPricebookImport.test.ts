import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'

const records = [
  // A float `price` and a foreign org id must not affect the stored cents or company.
  { name: 'Fake Old', description: 'Updated desc', category: 'Springs', priceCents: 2500, price: 99.999, hcpId: 'uuid-old', sku: 'OLD', org_id: '00000000-0000-0000-0000-000000000002' },
  { name: 'Fake Spring Swap', description: 'Replace springs, fake only', category: 'Springs / Torsion', priceCents: 123450, costCents: 1000, hcpId: 'uuid-fake-aaa', sku: 'FAKE-1', taxable: false, unit: 'each' },
  { name: 'Fake Spring Swap', description: 'Replace springs, fake only', category: 'Springs / Torsion', priceCents: 123450, hcpId: 'uuid-fake-aaa', sku: 'FAKE-1' },
  { name: 'Fake Roller', description: 'Nylon roller', category: 'Hardware', priceCents: 1210, costCents: 405, hcpId: 'uuid-fake-bbb', sku: 'FAKE-2', taxable: true, unit: 'each' },
  { name: 'Fake No Key', priceCents: 500 },
  { name: 'Fake Float', priceCents: '12.5', hcpId: 'uuid-float' },
]

const changed = records.map((row, i) => i === 0 ? { ...row, priceCents: 3000 } : row)

it('plans, updates exact cents, and keeps another company from seeing or undoing the batch', async () => {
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
      create table catalog_items (
        org_id uuid not null,
        id text not null,
        data jsonb not null,
        position integer not null default 0,
        deleted boolean not null default false,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        primary key (org_id, id)
      );
      create function public.touch_row() returns trigger language plpgsql as $$
      begin
        new.updated_at := now();
        return new;
      end $$;
      create trigger touch before update on catalog_items for each row execute function public.touch_row();
      alter table catalog_items enable row level security;
      alter table catalog_items force row level security;
      create policy "owners admins read pricebook" on catalog_items
        for select to authenticated using (my_role(org_id) in ('owner', 'admin'));
      create policy "admins add pricebook" on catalog_items
        for insert to authenticated with check (my_role(org_id) in ('owner', 'admin'));
      create policy "admins edit pricebook" on catalog_items
        for update to authenticated
        using (my_role(org_id) in ('owner', 'admin'))
        with check (my_role(org_id) in ('owner', 'admin'));
      ${migration('20261216130000_hcp_pricebook')}
      ${migration('20261216140000_hcp_pricebook_sku')}
      ${migration('20261216150000_hcp_pricebook_sync')}
      insert into catalog_items (org_id, id, data, hcp_external_id, hcp_sku) values
        ('${a}', 'old', '{"id":"old","category":"Springs","name":"Fake Old","price":10}', 'uuid-old', 'OLD');
      grant select on members to authenticated;
      grant select, insert, update on catalog_items to authenticated;
      set role authenticated;
      set test.uid = '${a}';
    `)

    async function run(rows: unknown[], token: string | null = null) {
      const result = await db.query<{ plan: { added: number, updated: number, unchanged: number, skipped: number, wrote: number, token: string, batch: string | null } }>(
        'select import_hcp_pricebook($1,$2) plan', [JSON.stringify(rows), token])
      return result.rows[0]!.plan
    }
    async function prices() {
      await db.exec('reset role')
      const result = await db.query<{ name: string, cents: string, org_id: string, deleted: boolean, inserted: string | null }>(
        `select data->>'name' as name, (((data->>'price')::numeric * 100))::bigint::text as cents, org_id::text, deleted, hcp_inserted_batch::text as inserted
         from catalog_items order by org_id::text, data->>'name'`)
      await db.exec(`set role authenticated; set test.uid = '${a}'`)
      return result.rows
    }

    const preview = await run(records)
    expect(preview).toMatchObject({ added: 2, updated: 1, unchanged: 1, skipped: 2, wrote: 3, batch: null })
    expect((await db.query('select id from catalog_items')).rows).toHaveLength(1)

    const confirmed = await run(records, preview.token)
    expect(confirmed.batch).toBeTruthy()
    expect(confirmed.wrote).toBe(3)
    await expect(run(records, preview.token)).rejects.toThrow('Preview')

    let saved = await prices()
    expect(saved).toEqual([
      { name: 'Fake Old', cents: '2500', org_id: a, deleted: false, inserted: null },
      { name: 'Fake Roller', cents: '1210', org_id: a, deleted: false, inserted: confirmed.batch },
      { name: 'Fake Spring Swap', cents: '123450', org_id: a, deleted: false, inserted: confirmed.batch },
    ])
    const described = await db.query<{ description: string | null, cost_ok: boolean }>(
      `select data->>'description' as description, (data->>'cost')::numeric = numeric '4.05' as cost_ok
       from catalog_items where org_id = '${a}' and data->>'name' = 'Fake Roller'`)
    expect(described.rows[0]).toEqual({ description: 'Nylon roller', cost_ok: true })

    const again = await run(records)
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 4, skipped: 2, wrote: 0 })
    const same = await run(records, again.token)
    expect(same.batch).toBeNull()
    expect(await prices()).toEqual(saved)

    const next = await run(changed)
    expect(next).toMatchObject({ added: 0, updated: 1, unchanged: 3, skipped: 2, wrote: 1 })
    const raised = await run(changed, next.token)
    expect(raised.batch).toBeTruthy()

    // Recent imports counts only items still linked to each batch.
    const recent = await db.query<{ batches: { batch: string, items: number }[] }>(
      'select list_hcp_pricebook_batches() as batches')
    expect(recent.rows[0]!.batches).toEqual(expect.arrayContaining([
      expect.objectContaining({ batch: confirmed.batch, items: 2 }),
      expect.objectContaining({ batch: raised.batch, items: 1 }),
    ]))
    expect((await prices()).find(row => row.name === 'Fake Old')!.cents).toBe('3000')

    await db.exec(`set test.uid = '${b}'`)
    await expect(run(records)).rejects.toThrow('owners')
    await db.exec("reset role; update members set role='owner' where user_id = '" + b + "'; set role authenticated")
    await db.exec(`set test.uid = '${b}'`)
    expect((await db.query('select id from catalog_items')).rows).toHaveLength(0)
    expect((await db.query(`select id from catalog_items where hcp_batch_id = '${raised.batch}'`)).rows).toHaveLength(0)
    const blocked = await db.query<{ undo: { removed: number, restored: number } }>(
      'select undo_hcp_pricebook($1) undo', [raised.batch])
    expect(blocked.rows[0]!.undo).toMatchObject({ removed: 0, restored: 0 })
    await db.exec('reset role')
    expect((await db.query<{ cents: string }>(
      `select (((data->>'price')::numeric * 100))::bigint::text as cents from catalog_items where id = 'old'`)).rows[0]!.cents).toBe('3000')

    await db.exec(`set role authenticated; set test.uid = '${a}'`)
    const undoneRaise = await db.query<{ undo: { removed: number, restored: number } }>(
      'select undo_hcp_pricebook($1) undo', [raised.batch])
    expect(undoneRaise.rows[0]!.undo).toMatchObject({ removed: 0, restored: 1 })
    expect((await prices()).find(row => row.name === 'Fake Old')!.cents).toBe('2500')

    const undoneInsert = await db.query<{ undo: { removed: number, restored: number } }>(
      'select undo_hcp_pricebook($1) undo', [confirmed.batch])
    expect(undoneInsert.rows[0]!.undo).toMatchObject({ removed: 2, restored: 1 })
    saved = await prices()
    expect(saved.filter(row => row.org_id === a && !row.deleted)).toEqual([
      { name: 'Fake Old', cents: '1000', org_id: a, deleted: false, inserted: null },
    ])
    const restored = await db.query<{ description: string | null }>(
      `select data->>'description' as description from catalog_items where id = 'old'`)
    expect(restored.rows[0]!.description).toBeNull()

    await db.exec(`set test.uid = '${b}'`)
    const other = await run(records)
    const otherDone = await run(records, other.token)
    expect(otherDone.wrote).toBe(3)
    await db.exec('reset role')
    const both = await db.query<{ org_id: string, n: string }>(
      `select org_id::text, count(*)::text as n from catalog_items where not deleted group by org_id order by 1`)
    expect(both.rows).toEqual([
      { org_id: a, n: '1' },
      { org_id: b, n: '3' },
    ])
    const stolen = await db.query(
      `select id from catalog_items where org_id = '${a}' and hcp_batch_id = '${otherDone.batch}'`)
    expect(stolen.rows).toHaveLength(0)

    await db.exec(`
      insert into catalog_items (org_id, id, data, hcp_sku) values
        ('${a}', 'sku-only', '{"id":"sku-only","category":"Hardware","name":"Fake Sku Only","price":10}', 'ONLY');
    `)
    await db.exec(`set role authenticated; set test.uid = '${a}'`)
    const skuRow = [{ name: 'Fake Sku Only', priceCents: 1000, hcpId: 'uuid-backfill', sku: 'ONLY' }]
    const fillPreview = await run(skuRow)
    expect(fillPreview).toMatchObject({ added: 0, updated: 1, unchanged: 0, wrote: 1 })
    const fill = await run(skuRow, fillPreview.token)
    expect(fill.batch).toBeTruthy()
    await db.exec('reset role')
    const backed = await db.query<{ ext: string, n: string }>(
      `select hcp_external_id as ext, count(*)::text as n from catalog_items
       where org_id = '${a}' and data->>'name' = 'Fake Sku Only' and not deleted
       group by hcp_external_id`)
    expect(backed.rows).toEqual([{ ext: 'uuid-backfill', n: '1' }])

    await db.exec(`set role authenticated; set test.uid = '${a}'`)
    const clashRow = [{ name: 'Fake Other', priceCents: 2000, hcpId: 'uuid-other', sku: 'OLD' }]
    const clashPreview = await run(clashRow)
    expect(clashPreview).toMatchObject({ added: 1, updated: 0, wrote: 1 })
    await run(clashRow, clashPreview.token)
    await db.exec('reset role')
    const oldId = await db.query<{ ext: string }>(`select hcp_external_id as ext from catalog_items where id = 'old'`)
    expect(oldId.rows[0]!.ext).toBe('uuid-old')

    await db.exec(`set role authenticated; set test.uid = '${a}'`)
    const undoneFill = await db.query<{ undo: { removed: number, restored: number } }>(
      'select undo_hcp_pricebook($1) undo', [fill.batch])
    expect(undoneFill.rows[0]!.undo).toMatchObject({ removed: 0, restored: 1 })
    await db.exec('reset role')
    const cleared = await db.query<{ ext: string | null, deleted: boolean }>(
      `select hcp_external_id as ext, deleted from catalog_items where id = 'sku-only'`)
    expect(cleared.rows[0]).toEqual({ ext: null, deleted: false })
  } finally {
    await db.close()
  }
}, 30000)
