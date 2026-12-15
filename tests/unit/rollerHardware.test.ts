import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { seedCatalog } from '../../app/utils/seed'
import { starterCatalog } from '../../app/utils/starter'
import { lineFromCatalog } from '../../app/utils/helpers'
import { workLines } from '../../app/utils/estimatePresent'

const defaults = seedCatalog().filter(c => ['Rollers', 'Hardware'].includes(c.category))

it('legacy seed has the settled tiers and hardware without company costs', () => {
  const book = seedCatalog()
  expect(book.some(c => c.name === 'Roller Set Installed')).toBe(false)
  const rollers = book.filter(c => c.category === 'Rollers')
  expect(rollers.map(c => [c.name, c.price, c.variants?.map(v => v.price), c.warrantyMonths])).toEqual([
    ['Rollers - Good', 299, [299, 399], undefined],
    ['Rollers - Better', 399, [399, 499], null],
    ['Rollers - Best', 499, [499, 599], null],
  ])
  expect(book.filter(c => c.category === 'Hardware').map(c => [c.name, c.price])).toEqual([
    ['Hinge Set Installed', 349], ['Quiet Hinge Kit Installed', 399],
    ['Opener Reinforcement Bracket Installed', 149], ['Bottom Bracket Replacement Single', 149],
    ['Top Bracket Replacement Single', 49], ['HD Flanged End Bearing Plates', 149],
    ['Sealed Center Bearing', 79],
  ])
  for (const c of defaults) expect(book.find(x => x.id === c.id)?.cost).toBeUndefined()
})

it('self-serve starter has the same structure with no prices', () => {
  const book = starterCatalog().filter(c => ['Rollers', 'Hardware'].includes(c.category))
  expect(book.filter(c => c.category === 'Rollers').map(c => c.name)).toEqual(['Rollers - Good', 'Rollers - Better', 'Rollers - Best'])
  expect(book.every(c => c.price === 0 && c.starter === true && c.cost === undefined && (c.variants ?? []).every(v => v.price === 0))).toBe(true)
  expect(new Set(book.map(c => c.name)).size).toBe(book.length)
  expect(book.every(c => c.description)).toBe(true)
})

it('gives customers a plain line name, not the internal tier label', () => {
  for (const c of seedCatalog().filter(x => x.category === 'Rollers')) {
    for (const v of c.variants!) {
      const line = lineFromCatalog(c, v.id)
      expect(line.name).toBe(c.customerName)
      expect(line.name).not.toMatch(/ - |add-on|standalone|\b(good|better|best)\b/i)
      expect(workLines({ items: [line] })[0]!.name).toBe(c.customerName)
    }
  }
})

it('moves legacy rows in place and backfills missing defaults once per book', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create table catalog_items(org_id text, id text, data jsonb, position int default 0,
        deleted boolean default false, primary key(org_id,id));
      create table templates (like catalog_items including defaults);
      insert into templates(org_id,id,data) values ('a','tpl-doors','{"addOnIds":["rollers"]}');
      insert into catalog_items(org_id,id,data) values
        ('a','rollers','{"category":"Doors","name":"Roller Set Installed","price":149}'),
        ('a','manual','{"category":"Repairs","name":"Premium Roller Replacement – Add-On","price":299,"cost":24}'),
        ('a','hinge','{"category":"Doors","name":"Hinge Set Installed","price":349}'),
        ('a','hw-bb-l','{"category":"Repairs","name":"Bottom Bracket Replacement - Single, Left","price":149}'),
        ('a','hw-bb-r','{"category":"Repairs","name":"Bottom Bracket Replacement - Single, Right","price":149}'),
        ('b','other','{}'),
        ('c','hw-roll-add','{"category":"Repairs","name":"Rollers - Add-On","price":299}'),
        ('d','mine','{"category":"Repairs","name":"Rollers - Add-On","price":349,"cost":30}');
    `)
    const sql = readFileSync('supabase/migrations/20261214130000_roller_hardware.sql', 'utf8')
    const snapshot = async () => (await db.query('select * from catalog_items order by org_id,id')).rows
    await db.exec(sql)
    const once = await snapshot()
    await db.exec(sql)
    expect(await snapshot()).toEqual(once)
    const book = async (org: string) => (await db.query<{ data: { category?: string } }>(
      'select data from catalog_items where org_id=$1 and not deleted order by position', [org])).rows.map(r => r.data)
    // Books without the #121 priced rows get the structure unpriced.
    const blank = (await book('b')).slice(1)
    expect(blank).toHaveLength(defaults.length)
    expect(blank.every((c: any) => c.price === 0 && c.starter === true && (c.variants ?? []).every((v: any) => v.price === 0))).toBe(true)
    expect((await book('b'))[0]).toEqual({})
    // A custom roller price is kept, and variants are built from it.
    const d = await book('d')
    expect(d).toContainEqual(expect.objectContaining({ name: 'Rollers - Good', price: 349, cost: 30, variants: [
      expect.objectContaining({ id: 'add-on', price: 349 }), expect.objectContaining({ id: 'standalone', price: 449 })] }))
    expect(d.filter((c: any) => c.price > 0)).toHaveLength(1)
    expect(await book('c')).toEqual(defaults)
    const a = await book('a')
    expect(a).toHaveLength(11)
    expect(a).toContainEqual(expect.objectContaining({ category: 'Hardware', name: 'Hinge Set Installed' }))
    expect(a.some(c => c.category === 'Doors' || c.category === 'Repairs')).toBe(false)
    expect(a).toContainEqual(expect.objectContaining({ category: 'Rollers', name: 'Rollers - Good', cost: 24 }))
    expect(a.filter(c => c.category === 'Hardware')).toHaveLength(8)
    expect((await db.query('select data from templates')).rows).toEqual([{ data: { addOnIds: ['manual'] } }])
  } finally {
    await db.close()
  }
}, 30000)
