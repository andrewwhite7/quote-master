import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const sql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261228140000_tech_job_reminders.sql'),
  'utf8',
)
const dayBeforeSql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261229160000_tech_job_reminders_day_before.sql'),
  'utf8',
)
const assigneeDedupeSql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261229170000_tech_job_reminders_assignee_dedupe.sql'),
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

it('adds the day-before reminder kind without changing the dedupe key', () => {
  expect(dayBeforeSql).toMatch(/drop constraint if exists tech_job_reminders_reminder_type_check/)
  expect(dayBeforeSql).toMatch(/reminder_type in \('tech_morning_of', 'tech_1h_before', 'tech_day_before'\)/)
  expect(dayBeforeSql).not.toMatch(/drop table/)
  expect(dayBeforeSql).not.toMatch(/primary key/)
})

it('adds assignee_id to the reminder primary key without dropping the table', () => {
  expect(assigneeDedupeSql).toMatch(/drop constraint if exists tech_job_reminders_pkey/)
  expect(assigneeDedupeSql).toMatch(/primary key \(org_id, job_id, reminder_type, scheduled_for, assignee_id\)/)
  expect(assigneeDedupeSql).not.toMatch(/drop table/)
})
