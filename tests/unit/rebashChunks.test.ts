import { describe, expect, it } from 'vitest'
import { applyChunkRenames, rebashChunks, refreshAssetMeta } from '../../scripts/rebash-chunks.mjs'

function page(css: string) {
  return [
    'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./child.BBBBBBBB.js","./entry.' + css + '.css"])))=>i.map(i=>d[i]);',
    'import("./child.BBBBBBBB.js")',
  ].join('\n')
}

function files(css: string) {
  return {
    '_nuxt/page.AAAAAAAA.js': page(css),
    '_nuxt/child.BBBBBBBB.js': 'console.log("child")\n',
    '_nuxt/shell.DDDDDDDD.js': 'import("./page.AAAAAAAA.js")\n',
    '_nuxt/other.CCCCCCCC.js': 'console.log("other")\n',
    'index.html': [
      '<script type="importmap">{"imports":{"#entry":"/_nuxt/page.AAAAAAAA.js"}}</script>',
      '<link rel="stylesheet" href="/_nuxt/entry.' + css + '.css">',
      '<link rel="modulepreload" href="/_nuxt/child.BBBBBBBB.js">',
      '<script type="module" src="/_nuxt/page.AAAAAAAA.js"></script>',
    ].join(''),
    'sw.js': 'importScripts("/sw-strategy.js")\n',
  }
}

function built(input: Record<string, string>) {
  return rebashChunks(input).files
}

function chunk(out: Record<string, string>, prefix: string) {
  const paths = Object.keys(out).filter((path) => path.startsWith(`_nuxt/${prefix}`))
  expect(paths).toHaveLength(1)
  return paths[0]!
}

describe('rebashChunks', () => {
  it('renames a chunk when its preload CSS changes, and chunks that import it', () => {
    const before = built(files('OLD11111'))
    const after = built(files('NEW22222'))

    expect(chunk(before, 'child.')).toBe(chunk(after, 'child.'))
    expect(chunk(before, 'other.')).toBe(chunk(after, 'other.'))
    expect(before[chunk(before, 'other.')]).toBe(after[chunk(after, 'other.')])

    expect(chunk(before, 'page.')).not.toBe(chunk(after, 'page.'))
    expect(chunk(before, 'shell.')).not.toBe(chunk(after, 'shell.'))

    const pagePath = chunk(after, 'page.')
    const childPath = chunk(after, 'child.')
    const shellPath = chunk(after, 'shell.')
    expect(after[pagePath]).toContain(`./${childPath.slice('_nuxt/'.length)}`)
    expect(after[pagePath]).toContain('entry.NEW22222.css')
    expect(after[pagePath]).not.toContain('entry.OLD11111.css')
    expect(after[pagePath]).not.toContain('child.BBBBBBBB.js')
    expect(after[shellPath]).toContain(`./${pagePath.slice('_nuxt/'.length)}`)
    expect(after[shellPath]).not.toContain('page.AAAAAAAA.js')

    expect(after['index.html']).toContain(`"/_nuxt/${pagePath.slice('_nuxt/'.length)}"`)
    expect(after['index.html']).toContain(`"/_nuxt/${childPath.slice('_nuxt/'.length)}"`)
    expect(after['index.html']).toContain('entry.NEW22222.css')
    expect(after['index.html']).not.toContain('page.AAAAAAAA.js')
    expect(after['index.html']).not.toContain('child.BBBBBBBB.js')
    expect(after['sw.js']).toBe('importScripts("/sw-strategy.js")\n')
  })

  it('keeps a cycle consistent when one side gains a new css url', () => {
    const input = (css: string) => ({
      '_nuxt/a.AAAAAAAA.js': `import("./b.BBBBBBBB.js")\n"./entry.${css}.css"\n`,
      '_nuxt/b.BBBBBBBB.js': 'import("./a.AAAAAAAA.js")\n',
    })
    const before = built(input('OLD11111'))
    const after = built(input('NEW22222'))
    const a = chunk(after, 'a.')
    const b = chunk(after, 'b.')
    expect(a).not.toBe(chunk(before, 'a.'))
    expect(b).not.toBe(chunk(before, 'b.'))
    expect(after[a]).toContain(`./${b.slice('_nuxt/'.length)}`)
    expect(after[b]).toContain(`./${a.slice('_nuxt/'.length)}`)
    expect(after[a]).not.toContain('b.BBBBBBBB.js')
    expect(after[b]).not.toContain('a.AAAAAAAA.js')
    expect(after[a]).toContain('entry.NEW22222.css')
  })

  it('is deterministic and leaves a hash-only chunk hash-only', () => {
    const input = { '_nuxt/Lcb3STd3.js': 'console.log("leaf")\n' }
    const once = built(input)
    const twice = built(input)
    expect(once).toEqual(twice)
    const path = Object.keys(once)[0]!
    expect(path).toMatch(/^_nuxt\/[A-Za-z0-9_-]{8}\.js$/)
    expect(once[path]).toBe('console.log("leaf")\n')
  })

  it('updates server chunk urls and leaves module ids alone', () => {
    const { files, renames } = rebashChunks({
      '_nuxt/page.AAAAAAAA.js': 'console.log("page")\n',
      'index.html': '<script src="/_nuxt/page.AAAAAAAA.js"></script>',
    })
    const next = [...renames.entries()].find(([from]) => from === 'page.AAAAAAAA.js')?.[1]
    expect(next).toBeTruthy()
    const server = [
      'const entryFileName = "page.AAAAAAAA.js";',
      'file:"page.AAAAAAAA.js"',
      '"_page.AAAAAAAA.js"',
      '"path": "../public/_nuxt/page.AAAAAAAA.js"',
    ].join('\n')
    const patched = applyChunkRenames(server, renames)
    expect(patched).toContain(`const entryFileName = "${next}";`)
    expect(patched).toContain(`file:"${next}"`)
    expect(patched).toContain(`"path": "../public/_nuxt/${next}"`)
    expect(patched).toContain('"_page.AAAAAAAA.js"')
    expect(patched).not.toContain('"page.AAAAAAAA.js"')

    const page = files[`_nuxt/${next}`]
    const meta = refreshAssetMeta(
      `"etag": "\\"old\\"",\n"mtime": "2026-01-01T00:00:00.000Z",\n"size": 1,\n"path": "../public/_nuxt/${next}"`,
      (base) => base === next ? Buffer.from(page) : null,
    )
    expect(meta).toContain(`"size": ${Buffer.byteLength(page)}`)
    expect(meta).not.toContain('"size": 1')
    expect(files['index.html']).toContain(`/_nuxt/${next}`)
  })
})
