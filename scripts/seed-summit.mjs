// Run with node --env-file=.env scripts/seed-summit.mjs (requires psql).
import { spawnSync } from 'node:child_process'
import { summitId } from '../shared/utils/summit.mjs'
import { summitSql } from './summit-demo.mjs'

const ref = 'cotooydvktvngmtwahmg'
const env = process.env
if (env.SUPABASE_PROJECT_REF !== ref || env.POSTGRES_HOST !== 'db.' + ref + '.supabase.co')
  throw Error('Expected the direct DEV database host and project ref')
if (!env.POSTGRES_PASSWORD || !env.QA_LOGIN_EMAIL) throw Error('Missing database password or QA_LOGIN_EMAIL')
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Denver' })
const input = summitSql(env, today)
const run = spawnSync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-h', env.POSTGRES_HOST, '-U', 'postgres', '-d', 'postgres', '-p', '5432'], {
  input, stdio: ['pipe', 'inherit', 'inherit'],
  env: { PATH: env.PATH, PGSSLMODE: 'require', PGPASSWORD: env.POSTGRES_PASSWORD },
})
if (run.error) throw run.error
if (run.status !== 0) throw Error('Summit seed failed')
console.log('Summit Garage Doors', summitId, today)
