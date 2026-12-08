// Lists the built app shell assets for the service worker to pre-cache.
// Nuxt's node preset writes .output/public; Nitro's Vercel preset writes
// .vercel/output/static. A garage with no signal can then open any route, not
// just the pages visited while online.
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { appVersion } from './app-version.mjs'

const candidates = [
  process.env.NITRO_OUTPUT_PUBLIC_DIR,
  process.env.VERCEL ? '.vercel/output/static' : undefined,
  '.output/public',
  '.vercel/output/static',
].filter(Boolean)

const root = candidates.find((dir) => existsSync(dir) && statSync(dir).isDirectory())
if (!root) {
  // A preset with no static output has nothing for the service worker to
  // pre-cache. Do not turn an otherwise valid deployment into a failed build.
  console.warn(`precache: skipped; no public output directory found (${candidates.join(', ')})`)
  process.exit(0)
}

const assets = new Set(['/manifest.webmanifest', '/icon.svg', '/apple-touch-icon.png'])

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(path)
      continue
    }
    const rel = relative(root, path).split(sep).join('/')
    // Build markers and the update check must always come from the network.
    if (rel === 'version.json' || rel === 'precache-manifest.json') continue
    // The worker script is registered with ?v=<build> and must not be answered
    // from this cache under the bare URL.
    if (rel === 'sw.js' || rel === 'sw-strategy.js') continue
    if (rel.startsWith('_nuxt/builds/')) continue
    if (/\.(?:js|css|webmanifest|svg|png|jpg|jpeg|webp|woff2?)$/i.test(rel)) assets.add(`/${rel}`)
  }
}

walk(root)
const manifest = { version: appVersion(), assets: [...assets].sort() }
writeFileSync(join(root, 'precache-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`precache: ${manifest.assets.length} assets for ${manifest.version} in ${root}`)
