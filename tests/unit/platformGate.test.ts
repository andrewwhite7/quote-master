import dashboard from '../../server/api/platform/dashboard.get'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, createError, toNodeListener } from 'h3'
import { createServer } from 'node:http'
import { once } from 'node:events'
import overview from '../../server/api/platform/overview.get'

const { getUser, query } = vi.hoisted(() => ({ getUser: vi.fn(), query: vi.fn() }))
vi.mock('#supabase/server', () => ({ serverSupabaseClient: () => ({ auth: { getUser } }) }))
vi.mock('../../server/utils/platformOverview', () => ({ platformOverview: query }))
const owner = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it.each(['owner', 'admin', 'tech', 'Sandbox QA', 'anonymous', 'unset'])('refuses %s at the API before querying', async role => {
  vi.stubEnv('PLATFORM_ADMIN_USER_IDS', role === 'unset' ? '' : owner)
  const user = role === 'anonymous' ? null : {
    id: role === 'unset' ? owner : other, role, user_metadata: { platform_admin: true },
  }
  getUser.mockResolvedValue({ data: { user }, error: null })
  const server = createServer(toNodeListener(createApp().use('/api/platform/overview', overview)))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing test port')
    const response = await fetch(`http://127.0.0.1:${address.port}/api/platform/overview`, {
      headers: { authorization: 'Bearer session' },
    })
    expect(response.status).toBe(role === 'anonymous' ? 401 : 403)
    expect(getUser).toHaveBeenCalledWith('session')
    expect(query).not.toHaveBeenCalled()
  } finally {
    server.close()
  }
})

it('checks the session cookie on both surfaces, including after revocation', async () => {
  vi.stubEnv('PLATFORM_ADMIN_USER_IDS', owner)
  vi.stubGlobal('useRuntimeConfig', () => ({
    public: { supabase: { url: 'http://localhost:54321' } }, supabase: { secretKey: 'fixture' },
  }))
  getUser.mockResolvedValue({ data: { user: { id: owner } }, error: null })
  query.mockResolvedValue({ companies: [{ name: '<script>', owners: [], subscription: 'active', trial: 'None' }], money: null })
  const app = createApp().use('/dashboard', dashboard).use('/overview', overview)
  const server = createServer(toNodeListener(app))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing test port')
    for (const path of ['dashboard', 'overview']) {
      const url = `http://127.0.0.1:${address.port}/${path}`
      vi.stubEnv('PLATFORM_ADMIN_USER_IDS', owner)
      const result = await fetch(url)
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toContain('no-store')
      if (path === 'dashboard') expect(await result.text()).toContain('&lt;script&gt;')
      vi.stubEnv('PLATFORM_ADMIN_USER_IDS', other)
      expect((await fetch(url)).status).toBe(403)
    }
    expect(query).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
    server.close()
  }
})

it('returns a styled page for browser denials and keeps JSON for other clients', async () => {
  vi.stubEnv('PLATFORM_ADMIN_USER_IDS', owner)
  vi.stubGlobal('useRuntimeConfig', () => ({
    public: { supabase: { url: 'http://localhost:54321' } }, supabase: { secretKey: 'fixture' },
  }))
  const server = createServer(toNodeListener(createApp().use('/dashboard', dashboard).use('/overview', overview)))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing test port')
    const base = `http://127.0.0.1:${address.port}`
    getUser.mockResolvedValue({ data: { user: null }, error: { message: 'missing' } })
    for (const path of ['dashboard', 'overview']) {
      const html = await fetch(`${base}/${path}`, { headers: { accept: 'text/html' } })
      expect(html.status).toBe(401)
      expect(html.headers.get('content-type')).toContain('text/html')
      expect(html.headers.get('content-security-policy')).toContain("default-src 'none'")
      expect(html.headers.get('cache-control')).toContain('no-store')
      const page = await html.text()
      expect(page).toContain('Sign in to view this page')
      expect(page).toContain('href="/login"')
      expect(page).toContain('<style')
      expect(page).not.toMatch(/<script/i)
      expect(page).not.toContain('__NUXT__')
      const json = await fetch(`${base}/${path}`)
      expect(json.status).toBe(401)
      expect(await json.text()).not.toContain('Sign in to view this page')
    }
    getUser.mockResolvedValue({ data: { user: { id: other } }, error: null })
    const denied = await fetch(`${base}/dashboard`, { headers: { accept: 'text/html' } })
    expect(denied.status).toBe(403)
    expect(await denied.text()).toContain("You don't have access")
    expect(query).not.toHaveBeenCalled()
    getUser.mockResolvedValue({ data: { user: { id: owner } }, error: null })
    query.mockRejectedValue(createError({ statusCode: 502, statusMessage: 'Company data unavailable' }))
    const down = await fetch(`${base}/dashboard`, { headers: { accept: 'text/html' } })
    expect(down.status).toBe(502)
    const downPage = await down.text()
    expect(downPage).toContain('Company data unavailable')
    expect(downPage).not.toMatch(/<script/i)
  } finally {
    vi.unstubAllGlobals()
    server.close()
  }
})
