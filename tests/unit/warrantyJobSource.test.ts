import { describe, expect, it } from 'vitest'
import { warrantyJobNotice, warrantyJobSource } from '../../app/utils/warranty'

describe('warranty job source', () => {
  it('treats an owner with a live job as live and shows no deleted notice', () => {
    const source = warrantyJobSource({ jobId: 'job-1', jobPresent: true, seesAllJobs: true })
    expect(source).toBe('live')
    expect(warrantyJobNotice(source, false, true)).toBe('')
  })

  it('treats an owner with a missing job as deleted', () => {
    const source = warrantyJobSource({ jobId: 'job-1', jobPresent: false, seesAllJobs: true })
    expect(source).toBe('deleted')
    expect(warrantyJobNotice(source, false, true)).toBe(
      'The job this record came from was deleted. The coverage still stands unless you void it.',
    )
  })

  it('treats a tech with a hidden job as hidden and never suggests voiding', () => {
    const source = warrantyJobSource({ jobId: 'job-1', jobPresent: false, seesAllJobs: false })
    expect(source).toBe('hidden')
    expect(warrantyJobNotice(source, false, false)).toBe('')
    expect(warrantyJobNotice(source, false, false)).not.toMatch(/void/i)
  })

  it('shows the voided deleted-job notice when the job is known deleted', () => {
    const source = warrantyJobSource({ jobId: 'job-1', jobPresent: false, jobDeleted: true, seesAllJobs: true })
    expect(source).toBe('deleted')
    expect(warrantyJobNotice(source, true, true)).toBe(
      'The job this record came from was deleted. This warranty is voided, so the parts are not covered.',
    )
  })

  it('tells a tech a job was deleted only when that deletion is known, without suggesting void', () => {
    const source = warrantyJobSource({ jobId: 'job-1', jobPresent: false, jobDeleted: true, seesAllJobs: false })
    expect(source).toBe('deleted')
    const notice = warrantyJobNotice(source, false, false)
    expect(notice).toBe('The job this record came from was deleted. The coverage still stands.')
    expect(notice).not.toMatch(/void/i)
  })
})
