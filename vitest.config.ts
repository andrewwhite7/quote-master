import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'
// Unit tests: no browser, no e2e. warrantySql.test.ts talks to Postgres only
// when WARRANTY_TEST_DATABASE_URL is set; otherwise that file skips.
// Run with npm run test:unit.
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { '~': fileURLToPath(new URL('./app', import.meta.url)) },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
})
