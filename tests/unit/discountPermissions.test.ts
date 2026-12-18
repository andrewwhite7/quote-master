import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'

it('keeps office discounts on tech edits and removes forged discounts', async () => {
  const db = new PGlite()
  try {
    await db.exec('create function public.without_costs(jsonb) returns jsonb language sql as $$ select $1 $$')
    await db.exec(readFileSync('supabase/migrations/20261218130000_line_discount_permissions.sql', 'utf8'))
    const saved = { id: 'a', price: 50, discount: { type: 'amount', value: 5 } }
    const changed = { id: 'a', price: 0, discount: { type: 'percent', value: 100 } }
    const { rows } = await db.query(`
      select tech_mark($1, $2, 'tech') as quote,
             tech_mark($1, null, 'tech') as fresh,
             merge_line_private(jsonb_build_array($2::jsonb), jsonb_build_array($1::jsonb), true) as job,
             job_without_money(jsonb_build_object('items', jsonb_build_array($2::jsonb))) as hidden
    `, [JSON.stringify(changed), JSON.stringify(saved)])
    expect(rows[0]).toEqual({
      quote: { ...changed, discount: saved.discount },
      fresh: { id: 'a', price: 0 },
      job: [saved],
      hidden: { items: [{ id: 'a', price: 0 }] },
    })
  } finally {
    await db.close()
  }
}, 20000)
