import { describe, expect, it } from 'vitest'
import { companyLabel } from '../../app/utils/companyLabel'

describe('companyLabel', () => {
  it('uses the organization name for the QA sandbox so it matches Settings', () => {
    expect(companyLabel('QA Sandbox (test data)', 'QA Sandbox (test)')).toBe('QA Sandbox (test data)')
  })

  it('keeps a real company’s business name', () => {
    expect(companyLabel('True Safe LLC', 'TrueSafe Garage Door Repair')).toBe('TrueSafe Garage Door Repair')
  })

  it('falls back to the organization name when the business name is blank', () => {
    expect(companyLabel('True Safe LLC', '')).toBe('True Safe LLC')
  })
})
