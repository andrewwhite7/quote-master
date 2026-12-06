import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
// Unit tests only: no database, no browser, no e2e. Run with npm run test:unit.
export default defineConfig({
  resolve: {
    alias: { '~': fileURLToPath(new URL('./app', import.meta.url)) },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
})
