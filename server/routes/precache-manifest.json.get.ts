// Nitro's node-server snapshots public files at build time. The precache
// manifest is written after that snapshot (hashes change in rebash-chunks),
// so e2e/`nuxt preview` would otherwise answer this URL with the SPA HTML
// shell. The service worker would then skip precache, and a WebKit offline
// reload would die on uncached entry CSS/JS. Vercel serves the static file.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CANDIDATES = [
  '.output/public/precache-manifest.json',
  '.vercel/output/static/precache-manifest.json',
  'public/precache-manifest.json',
]

export default defineEventHandler((event) => {
  const file = CANDIDATES.map((rel) => resolve(process.cwd(), rel)).find((path) => existsSync(path))
  if (!file) throw createError({ statusCode: 404, statusMessage: 'Precache manifest missing' })
  setHeader(event, 'Content-Type', 'application/json; charset=utf-8')
  setHeader(event, 'Cache-Control', 'no-cache')
  return JSON.parse(readFileSync(file, 'utf8'))
})
