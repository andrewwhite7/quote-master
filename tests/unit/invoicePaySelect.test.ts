import { describe, expect, it } from 'vitest'
import { missingDbColumn } from '../../server/utils/invoicePaySelect'

describe('missingDbColumn', () => {
  it('recognizes a missing Terminal column and ignores other errors', () => {
    expect(missingDbColumn({ code: '42703', message: 'column invoices.terminal_payment_intent_id does not exist' }, 'terminal_payment_intent_id')).toBe(true)
    expect(missingDbColumn({ message: "Could not find the 'terminal_payment_intent_id' column of 'invoices' in the schema cache" }, 'terminal_payment_intent_id')).toBe(true)
    expect(missingDbColumn({ message: 'network down' }, 'terminal_payment_intent_id')).toBe(false)
  })
})
