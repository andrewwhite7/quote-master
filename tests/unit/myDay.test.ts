import { describe, expect, it } from 'vitest'
import { callUrl, isIOS, navigateUrl, textUrl, nextUpJob, todaysJobsFor } from '../../app/utils/myDay'
import type { Job } from '../../app/utils/types'

const TODAY = '2026-12-09'
const job = (o: Partial<Job>) => ({ id: 'x', status: 'scheduled', scheduledDate: TODAY, arrivalWindow: '8–10 AM', assigneeId: '', assigneeName: '', serviceAddress: '', customer: { name: 'C', phone: '' }, ...o }) as unknown as Job

describe('todaysJobsFor', () => {
  const jobs = [
    job({ id: 'late', arrivalWindow: '2–4 PM', assigneeId: 'me' }),
    job({ id: 'early', arrivalWindow: '8–10 AM', assigneeId: 'me' }),
    job({ id: 'other', assigneeId: 'you' }),
    job({ id: 'none' }),
    job({ id: 'named', assigneeName: 'Me' }),
    job({ id: 'cancelled', assigneeId: 'me', status: 'cancelled' }),
    job({ id: 'tomorrow', assigneeId: 'me', scheduledDate: '2026-12-10' }),
  ]
  it('tech mode shows only own jobs by id, in window order', () => {
    expect(todaysJobsFor(jobs, TODAY, { mineOnly: true, userId: 'me' }).map((j) => j.id)).toEqual(['early', 'late'])
  })
  it('shows nothing in mine mode without a user id', () => {
    expect(todaysJobsFor(jobs, TODAY, { mineOnly: true })).toEqual([])
  })
  it('mine mode with an empty user id never matches unassigned jobs', () => {
    const unassigned = [job({ id: 'a', assigneeId: '' }), job({ id: 'b', assigneeId: undefined as unknown as string })]
    expect(todaysJobsFor(unassigned, TODAY, { mineOnly: true, userId: '' })).toEqual([])
    expect(todaysJobsFor(unassigned, TODAY, { mineOnly: true, userId: undefined })).toEqual([])
  })
  it('everyone mode keeps all of today except cancelled', () => {
    expect(todaysJobsFor(jobs, TODAY, { mineOnly: false }).map((j) => j.id)).toEqual(['early', 'other', 'none', 'named', 'late'])
  })
})

describe('nextUpJob', () => {
  it('skips completed, invoiced, paid and cancelled', () => {
    const list = ['completed', 'invoiced', 'paid', 'cancelled'].map((status) => job({ status: status as Job['status'] }))
    expect(nextUpJob(list)).toBeUndefined()
    expect(nextUpJob([...list, job({ id: 'n', status: 'in_progress' })])?.id).toBe('n')
  })
})

describe('links', () => {
  it('navigate: Apple Maps directions on iOS, Google Maps dir elsewhere', () => {
    expect(navigateUrl('1 Main St, Dallas', true)).toBe('https://maps.apple.com/?daddr=1%20Main%20St%2C%20Dallas&dirflg=d')
    expect(navigateUrl('1 Main St, Dallas', false)).toBe('https://www.google.com/maps/dir/?api=1&destination=1%20Main%20St%2C%20Dallas')
    expect(navigateUrl('  ', true)).toBe('')
    expect(navigateUrl('', false)).toBe('')
  })
  it('detects iOS, including iPadOS posing as a Mac', () => {
    expect(isIOS({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' })).toBe(true)
    expect(isIOS({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true)
    expect(isIOS({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false)
    expect(isIOS({ userAgent: 'Mozilla/5.0 (Linux; Android 14)' })).toBe(false)
    expect(isIOS(undefined)).toBe(false)
  })
  it('call keeps every digit and the country code', () => {
    expect(callUrl('(469) 238-1831')).toBe('tel:4692381831')
    expect(callUrl('+1 (469) 238-1831')).toBe('tel:+14692381831')
    expect(callUrl('')).toBe('')
    expect(callUrl('call me')).toBe('')
  })
  it('call keeps extensions as a pause', () => {
    expect(callUrl('469-238-1831 x123')).toBe('tel:4692381831,123')
    expect(callUrl('469-238-1831 ext. 45')).toBe('tel:4692381831,45')
    expect(callUrl('469-238-1831;ext=7')).toBe('tel:4692381831,7')
    expect(callUrl('469-238-1831,9')).toBe('tel:4692381831,9')
    expect(callUrl('469-238-1831 #22')).toBe('tel:4692381831,22')
  })
  it('text link drops the extension', () => {
    expect(textUrl('+1 469 238 1831 x12')).toBe('sms:+14692381831')
    expect(textUrl('')).toBe('')
  })
})
