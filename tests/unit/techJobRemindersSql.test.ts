import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const sql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261228140000_tech_job_reminders.sql'),
  'utf8',
)

it('creates a service-role tech_job_reminders table keyed for reschedule-safe dedupe', () => {
  expect(sql).toMatch(/create table public\.tech_job_reminders/)
  expect(sql).toMatch(/primary key \(org_id, job_id, reminder_type, scheduled_for\)/)
  expect(sql).toMatch(/reminder_type in \('tech_morning_of', 'tech_1h_before'\)/)
  expect(sql).toMatch(/enable row level security/)
  expect(sql).toMatch(/revoke all on public\.tech_job_reminders from anon, authenticated/)
  expect(sql).not.toMatch(/create policy/)
  expect(sql).toMatch(/tech_job_reminders_open_idx/)
})
