import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const sql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261222160000_customer_notifications.sql'),
  'utf8',
)

it('creates a service-role customer_notifications table with RLS and atomic claim', () => {
  expect(sql).toMatch(/create table public\.customer_notifications/)
  expect(sql).toMatch(/primary key \(org_id, job_id, kind, schedule_key\)/)
  expect(sql).toMatch(/kind in \('job_booked', 'day_before', 'job_finished'\)/)
  expect(sql).toMatch(/enable row level security/)
  expect(sql).toMatch(/revoke all on public\.customer_notifications from anon, authenticated/)
  expect(sql).not.toMatch(/create policy/)
  expect(sql).toMatch(/claim_customer_notifications/)
  expect(sql).toMatch(/for update skip locked/)
  expect(sql).toMatch(/grant execute on function public\.claim_customer_notifications\(uuid, integer\) to service_role/)
})
