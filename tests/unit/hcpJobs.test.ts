import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseCents, parseDay, parseHcpJobs } from '../../app/utils/hcpImport/jobs'

// Synthetic data only.
const HEADER = 'Job Number,Invoice Number,Customer ID,Customer Name,Email,Mobile Number,Address,City,State,Postal Code,Job Description,Line Items,Job Notes,Job Status,Total,Completed Date,Scheduled Date'

describe('parseCents', () => {
  it('reads currency into exact integer cents', () => {
    expect(parseCents('$1,234.50')).toBe(123450)
    expect(parseCents('1234.5')).toBe(123450)
    expect(parseCents('0.29')).toBe(29)
    expect(parseCents('19.99')).toBe(1999)
    expect(parseCents('.5')).toBe(50)
    expect(parseCents('(12.00)')).toBe(-1200)
    expect(parseCents('-$3')).toBe(-300)
    expect(parseCents('$0')).toBe(0)
  })
  it('rejects blank and unreadable values', () => {
    expect(parseCents('')).toBeNull()
    expect(parseCents('abc')).toBeNull()
    expect(parseCents('1.234')).toBeNull()
    expect(parseCents('12,34')).toBeNull()
  })
})

describe('parseDay', () => {
  it('accepts ISO and US dates and rejects impossible ones', () => {
    expect(parseDay('2026-03-04')).toBe('2026-03-04')
    expect(parseDay('3/4/2026 10:30 AM')).toBe('2026-03-04')
    expect(parseDay('12/1/26')).toBe('2026-12-01')
    expect(parseDay('2026-02-30')).toBe('')
    expect(parseDay('soon')).toBe('')
  })
})

describe('parseHcpJobs', () => {
  const csv = [
    HEADER,
    'J100,INV-7,C1,Test Person,test@example.com,555-010-0101,1 Fake St,Faketown,OR,97000,Spring replacement,"Torsion spring\nRoller set","Warranty: 2 years, parts only",Complete rated,"$1,234.50",2026-03-04,2026-03-03',
    'J101,,C2,Open Person,,,,,,,Tune up,,,Scheduled,$100.00,,2026-12-30',
    'J102,,C3,Gone Person,,,,,,,Estimate visit,,,Canceled,$0.00,,2026-02-01',
    'J103,,,Bad Total,,,,,,,Opener,,,Complete,twelve dollars,2026-02-02,',
    'J104,,,No Date,,,,,,,Opener,,,Complete,$10.00,,',
    ',,,,,,,,,,,,,,,,',
    ',,,,,,,,,,Walk,,,Complete,$5.00,2026-02-02,',
    'J100,,C1,Test Person,,,,,,,Repeat row,,,Complete,$1.00,2026-03-05,',
    ',,,Same Day,,,,,,,Door tune,,,Complete,$80.00,3/9/2026,',
    ',,,same   day,,,,,,,Door tune,,,Complete,$80.00,2026-03-09,',
  ].join('\r\n')

  it('parses a completed job with cents, dates, notes and line items', () => {
    const { jobs, unknownColumns } = parseHcpJobs('﻿' + csv)
    expect(unknownColumns).toBeUndefined()
    expect(jobs[0]).toMatchObject({
      dedupeKey: 'id:J100', externalId: 'J100', invoiceNumber: 'INV-7',
      totalCents: 123450, completedDate: '2026-03-04',
      lineItems: ['Torsion spring', 'Roller set'],
      notes: 'Warranty: 2 years, parts only',
      customer: { externalId: 'C1', name: 'Test Person', email: 'test@example.com', phone: '+15550100101', address: '1 Fake St, Faketown, OR 97000' },
    })
    expect(jobs[0]!.description).toBe('Spring replacement\n\nTorsion spring\nRoller set\n\nNotes: Warranty: 2 years, parts only')
  })

  it('skips open and canceled jobs and counts them', () => {
    const r = parseHcpJobs(csv)
    expect(r.skippedOpen).toBe(2)
    expect(r.jobs.some((j) => j.externalId === 'J101' || j.externalId === 'J102')).toBe(false)
    expect(r.warnings.filter((w) => w.code === 'not-completed')).toHaveLength(2)
  })

  it('skips unreadable totals, missing dates and missing customers with warnings', () => {
    const codes = parseHcpJobs(csv).warnings.map((w) => w.code)
    expect(codes).toContain('bad-total')
    expect(codes).toContain('no-date')
    expect(codes).toContain('no-customer')
  })

  it('drops repeated job numbers and repeated customer+day+total rows within a file', () => {
    const r = parseHcpJobs(csv)
    expect(r.jobs.filter((j) => j.externalId === 'J100')).toHaveLength(1)
    expect(r.jobs.filter((j) => j.customer.name.toLowerCase().replace(/\s+/g, ' ') === 'same day')).toHaveLength(1)
    expect(r.jobs.find((j) => j.customer.name === 'Same Day')!.dedupeKey).toBe('cdt:same day|2026-03-09|8000')
    expect(r.warnings.filter((w) => w.code === 'duplicate-job')).toHaveLength(2)
  })

  it('imports a job with no total as $0.00 and warns', () => {
    const r = parseHcpJobs([HEADER, 'J9,,,Zero Person,,,,,,,Visit,,,Complete,,2026-01-02,'].join('\n'))
    expect(r.jobs[0]!.totalCents).toBe(0)
    expect(r.warnings[0]!.code).toBe('no-total')
  })

  it('falls back to first and last name and a completed date when status is missing', () => {
    const r = parseHcpJobs('First Name,Last Name,Total,Completed Date\nAnn,Test,$5.00,2026-01-05')
    expect(r.jobs[0]).toMatchObject({ customer: { name: 'Ann Test' }, totalCents: 500, completedDate: '2026-01-05' })
  })

  it('reports unrecognized columns', () => {
    const r = parseHcpJobs('Job Number,Customer Name,Total,Status,Completed Date,Mystery\nJ1,A B,$1,Complete,2026-01-01,x')
    expect(r.unknownColumns).toEqual(['Mystery'])
  })

  it('handles empty and malformed files', () => {
    expect(parseHcpJobs('')).toEqual({ jobs: [], skippedOpen: 0, warnings: [] })
    expect(parseHcpJobs('   \n')).toMatchObject({ jobs: [] })
    expect(parseHcpJobs(',,\n1,2,3').warnings[0]!.code).toBe('no-header')
    expect(parseHcpJobs('Foo,Bar\n1,2')).toMatchObject({ jobs: [], warnings: [{ code: 'no-columns' }] })
    expect(parseHcpJobs(HEADER).jobs).toEqual([])
  })

  it('reads a Jobs list export with Job #, Job amount, and home-only customer phones', () => {
    const r = parseHcpJobs('\uFEFF' + readFileSync('tests/fixtures/hcp/jobs-list.csv', 'utf8'))
    expect(r.jobs).toHaveLength(1)
    expect(r.jobs[0]).toMatchObject({
      externalId: 'J-FAKE-1', totalCents: 123450, completedDate: '2026-03-04',
      customer: { name: 'Aspen Fake', email: 'aspen.fake@example.invalid', phone: '+12025550102' },
    })
    expect(r.skippedOpen).toBe(1)
  })
})
