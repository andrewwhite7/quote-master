import { describe, expect, it } from 'vitest'
import {
  applyJobStatus,
  formatJobDuration,
  jobDurationMs,
  preserveStartedAt,
} from '../../app/utils/jobs'
import type { Job } from '../../app/utils/types'

function job(over: Partial<Job> = {}): Job {
  return {
    id: 'j1',
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    status: 'scheduled',
    customer: { name: 'A', phone: '', email: '', address: '' },
    serviceAddress: '',
    description: '',
    items: [],
    scheduledDate: '',
    arrivalWindow: '',
    assigneeId: '',
    assigneeName: '',
    ...over,
  }
}

describe('startedAt on first in_progress', () => {
  it('records startedAt the first time status becomes in_progress', () => {
    const j = job()
    applyJobStatus(j, 'in_progress', '2026-12-10T15:00:00.000Z')
    expect(j.status).toBe('in_progress')
    expect(j.startedAt).toBe('2026-12-10T15:00:00.000Z')
    expect(j.updatedAt).toBe('2026-12-10T15:00:00.000Z')
  })

  it('keeps the original startedAt when the job is reopened and started again', () => {
    const j = job({ status: 'in_progress', startedAt: '2026-12-10T15:00:00.000Z' })
    applyJobStatus(j, 'scheduled', '2026-12-10T16:00:00.000Z')
    expect(j.startedAt).toBe('2026-12-10T15:00:00.000Z')
    applyJobStatus(j, 'in_progress', '2026-12-11T09:00:00.000Z')
    expect(j.startedAt).toBe('2026-12-10T15:00:00.000Z')
  })

  it('does not stamp startedAt for other status changes', () => {
    const j = job()
    applyJobStatus(j, 'cancelled', '2026-12-10T15:00:00.000Z')
    expect(j.startedAt).toBeUndefined()
  })

  it('does not invent a start for a job that is already in progress', () => {
    const j = job({ status: 'in_progress' })
    applyJobStatus(j, 'in_progress', '2026-12-10T15:00:00.000Z')
    expect(j.startedAt).toBeUndefined()
  })

  it('restores a saved startedAt if an edit omitted it', () => {
    const edited = job({ startedAt: undefined })
    preserveStartedAt(edited, '2026-12-10T15:00:00.000Z')
    expect(edited.startedAt).toBe('2026-12-10T15:00:00.000Z')
  })
})

describe('job duration and formatting', () => {
  it('measures completedAt minus startedAt on finished jobs', () => {
    expect(jobDurationMs(job({
      status: 'completed',
      startedAt: '2026-12-10T15:00:00.000Z',
      completedAt: '2026-12-10T15:42:00.000Z',
    }))).toBe(42 * 60_000)
    expect(jobDurationMs(job({
      status: 'invoiced',
      startedAt: '2026-12-10T15:00:00.000Z',
      completedAt: '2026-12-10T16:15:00.000Z',
    }))).toBe(75 * 60_000)
  })

  it('returns null for missing, inverted, or unfinished timestamps', () => {
    expect(jobDurationMs(job({ status: 'completed', completedAt: '2026-12-10T16:00:00.000Z' }))).toBeNull()
    expect(jobDurationMs(job({ status: 'completed', startedAt: '2026-12-10T16:00:00.000Z' }))).toBeNull()
    expect(jobDurationMs(job({
      status: 'completed',
      startedAt: '2026-12-10T16:00:00.000Z',
      completedAt: '2026-12-10T15:00:00.000Z',
    }))).toBeNull()
    expect(jobDurationMs(job({
      status: 'in_progress',
      startedAt: '2026-12-10T15:00:00.000Z',
      completedAt: '2026-12-10T16:00:00.000Z',
    }))).toBeNull()
    expect(jobDurationMs(job({
      status: 'completed',
      startedAt: 'not-a-date',
      completedAt: '2026-12-10T16:00:00.000Z',
    }))).toBeNull()
  })

  it('formats minutes and hours, and uses an em dash when there is no duration', () => {
    expect(formatJobDuration(42 * 60_000)).toBe('42m')
    expect(formatJobDuration(75 * 60_000)).toBe('1h 15m')
    expect(formatJobDuration(60 * 60_000)).toBe('1h')
    expect(formatJobDuration(0)).toBe('0m')
    expect(formatJobDuration(null)).toBe('—')
    expect(formatJobDuration(-1)).toBe('—')
  })
})
