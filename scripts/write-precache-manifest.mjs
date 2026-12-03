// Lists the built app shell assets for the service worker to pre-cache.
// Runs after `nuxt build`, when .output/public is complete. A garage with no
// signal can then open any route, not just the pages visited while online.
import { readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { appVersion } from './app-version.mjs'

const root = '.output/public'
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
    if (rel.startsWith('_nuxt/builds/')) continue
    if (/\.(?:js|css|webmanifest|svg|png|jpg|jpeg|webp|woff2?)$/i.test(rel)) assets.add(`/${rel}`)
  }
}

walk(root)
const manifest = { version: appVersion(), assets: [...assets].sort() }
writeFileSync(join(root, 'precache-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`precache: ${manifest.assets.length} assets for ${manifest.version}`)