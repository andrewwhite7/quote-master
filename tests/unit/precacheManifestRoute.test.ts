import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const route = readFileSync(new URL('../../server/routes/precache-manifest.json.get.ts', import.meta.url), 'utf8')
const worker = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')

describe('precache manifest serving (#70)', () => {
  it('serves the post-build manifest from the node output dirs', () => {
    expect(route).toContain('.output/public/precache-manifest.json')
    expect(route).toContain('.vercel/output/static/precache-manifest.json')
    expect(route).toContain('application/json')
  })

  it('does not treat an HTML fallback as the precache list', () => {
    expect(worker).toContain("type.includes('json')")
  })
})
