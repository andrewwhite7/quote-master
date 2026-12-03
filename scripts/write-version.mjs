// Writes the version file the app compares against to notice a new deploy.
// Runs before every build, so a cached Nuxt build can't make the app think
// it's already on the newest version.
import { mkdirSync, writeFileSync } from 'node:fs'
import { appVersion } from './app-version.mjs'
mkdirSync('public', { recursive: true })
writeFileSync('public/version.json', JSON.stringify({ id: appVersion() }) + '\n')
