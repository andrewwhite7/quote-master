import { describe, expect, it } from 'vitest'
import { looksLikeEmail, presentPerson } from '../../app/utils/presentPerson'

describe('presentPerson', () => {
  it('keeps a real name', () => {
    expect(presentPerson('Andrew White')).toBe('Andrew White')
  })
  it('shows the local part of an email instead of the address', () => {
    expect(looksLikeEmail('andrewj@example.com')).toBe(true)
    expect(presentPerson('andrewj@example.com')).toBe('andrewj')
  })
  it('falls back when the value is empty', () => {
    expect(presentPerson('  ', 'No name')).toBe('No name')
    expect(presentPerson(undefined)).toBe('Unassigned')
  })
})
