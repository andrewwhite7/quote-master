import { describe, expect, it } from 'vitest'
import { chargeAmountProblem, friendlyChargeError } from '../../app/utils/chargeAmount'

describe('charge amount messages', () => {
  it('explains zero, too high, and bad format', () => {
    expect(chargeAmountProblem(0, 80)).toBe('Amount must be more than zero.')
    expect(chargeAmountProblem(90, 80)).toBe("That's more than the 80.00 still due.")
    expect(chargeAmountProblem(Number.NaN, 80)).toBe('Enter a valid dollar amount.')
    expect(chargeAmountProblem(12.345, 80)).toBe('Use dollars and cents only, like 12.50.')
    expect(chargeAmountProblem(20, 80)).toBe('')
  })

  it('replaces a raw fetch failure with a friendly offline message', () => {
    expect(friendlyChargeError('Failed to fetch', true)).toBe("You're offline. Card payments need a connection. Reconnect to continue.")
    expect(friendlyChargeError('Failed to fetch', false)).toBe("You're offline. Card payments need a connection. Reconnect to continue.")
    expect(friendlyChargeError('Card declined.', true)).toBe('Card declined.')
  })
})
