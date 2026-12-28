import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

function loadStrategy() {
  const self: { qmSw?: Record<string, (...args: never[]) => unknown> } = {}
  runInNewContext(readFileSync(new URL('../../public/sw-strategy.js', import.meta.url), 'utf8'), { self })
  return self.qmSw!
}

describe('service worker subresource policy', () => {
  const sw = loadStrategy()
  const worker = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')

  it('serves a cached subresource without going to the network', () => {
    expect(sw.beginSubresource(true)).toBe('cache')
    expect(sw.beginSubresource(false)).toBe('network')
  })

  it('does not store 404s or text/plain and text/html asset bodies', () => {
    expect(sw.isCacheableSubresource('/_nuxt/entry.OLD.css', false, 'text/plain')).toBe(false)
    expect(sw.isCacheableSubresource('/_nuxt/entry.OLD.css', true, 'text/plain; charset=utf-8')).toBe(false)
    expect(sw.isCacheableSubresource('/_nuxt/app.js', true, 'text/html')).toBe(false)
    expect(sw.isCacheableSubresource('/_nuxt/entry.NEW.css', true, 'text/css')).toBe(true)
    expect(sw.isCacheableSubresource('/_nuxt/app.js', true, 'application/javascript')).toBe(true)
    expect(sw.isCacheableSubresource('/icon.svg', true, 'image/svg+xml')).toBe(true)
    expect(sw.isCacheableSubresource('/icon.svg', false, 'image/svg+xml')).toBe(false)

    const missed = sw.finishSubresource({
      ok: false,
      contentType: 'text/plain',
      pathname: '/_nuxt/entry.OLD.css',
      thrown: false,
      hasCache: false,
    })
    expect(missed).toEqual({ store: false, use: 'network' })
  })

  it('falls back to the cache when the network throws, otherwise Response.error()', () => {
    expect(sw.finishSubresource({
      ok: false,
      contentType: '',
      pathname: '/_nuxt/app.js',
      thrown: true,
      hasCache: true,
    })).toEqual({ store: false, use: 'cache' })
    expect(sw.finishSubresource({
      ok: false,
      contentType: '',
      pathname: '/_nuxt/app.js',
      thrown: true,
      hasCache: false,
    })).toEqual({ store: false, use: 'error' })
  })

  it('drops every cache from the previous build on activate', () => {
    expect(sw.cachesToDelete(['qm-old', 'qm-new', 'other'], 'qm-new')).toEqual(['qm-old', 'other'])
    expect(sw.cachesToDelete(['qm-new'], 'qm-new')).toEqual([])
  })

  it('wires the worker to the same decisions', () => {
    expect(worker).toContain("importScripts(`/sw-strategy.js?v=${encodeURIComponent(BUILD)}`)")
    expect(worker).toContain('beginSubresource')
    expect(worker).toContain('finishSubresource')
    expect(worker).toContain('cachesToDelete')
    expect(worker).toContain('Response.error()')
    expect(worker).toContain("'/dev-login'")
    expect(worker).toContain("'/sw-strategy.js'")
    expect(worker).toContain("type.includes('json')")
    expect(worker).not.toContain('const r = await fetch(req)\n    if (r.ok')
  })
})
