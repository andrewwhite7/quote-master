import { describe, expect, it } from 'vitest'
import { warrantyDraftProblem, warrantyRecordProblem, warrantyStartProblem } from '../../app/utils/warrantyEdit'
import type { WarrantyComponentDraft } from '../../app/utils/warranty'

const draft = (extra: Partial<WarrantyComponentDraft> = {}): WarrantyComponentDraft => ({
  key: 'springs', category: 'springs', label: 'Springs', mode: 'months', months: 24, superseded: false, ...extra,
})

describe('warranty edit validation (#619)', () => {
  it('rejects a blank start date instead of treating it as 1900', () => {
    expect(warrantyStartProblem('')).toMatch(/start date/)
    expect(warrantyStartProblem('1900-02-01')).toMatch(/1990/)
    expect(warrantyStartProblem('2026-12-31')).toBeNull()
  })

  it('rejects a blank part and a zero or negative term', () => {
    expect(warrantyDraftProblem([draft({ label: '  ' })], '2026-12-04')).toMatch(/part/)
    expect(warrantyDraftProblem([draft({ months: -1 })], '2026-12-04')).toMatch(/positive/)
    expect(warrantyDraftProblem([draft({ months: -5 })], '2026-12-04')).toMatch(/positive/)
    expect(warrantyDraftProblem([draft({ months: '-5' })], '2026-12-04')).toMatch(/positive/)
    expect(warrantyDraftProblem([draft({ months: 0 })], '2026-12-04')).toMatch(/positive/)
    expect(warrantyDraftProblem([draft({ mode: 'lifetime', months: 0 })], '2026-12-04')).toBeNull()
    expect(warrantyDraftProblem([draft()], '2026-12-04')).toBeNull()
  })

  it('rejects a stored record with a blank part, blank start, or bad term', () => {
    expect(warrantyRecordProblem({ startDate: '', components: [{ key: 'a', category: 'other', label: 'Part', termMonths: 12, lifetime: false, expiresAt: '2027-12-04', coverage: 'covered' }] })).toMatch(/start date/)
    expect(warrantyRecordProblem({ startDate: '2026-12-04', components: [{ key: 'a', category: 'other', label: '', termMonths: 12, lifetime: false, expiresAt: '2027-12-04', coverage: 'covered' }] })).toMatch(/part/)
    expect(warrantyRecordProblem({ startDate: '2026-12-04', components: [{ key: 'a', category: 'other', label: 'Part', termMonths: -1, lifetime: false, expiresAt: null, coverage: 'covered' }] })).toMatch(/positive/)
  })
})
