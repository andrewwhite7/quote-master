import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ADD_TO_CALENDAR_LABEL,
  addOnNote,
  APPLE_OUTLOOK_CALENDAR_LABEL,
  appointmentIcs,
  arrivalBounds,
  confirmationCopyBlob,
  customerConfirmation,
  customerCopyIsSafe,
  googleCalendarUrl,
  INCLUDES_ADDONS_LABEL,
  PAY_DEPOSIT_LABEL,
  publicHandoffFromRecords,
  publicPayPath,
  UNSCHEDULED_NEXT,
} from '../../app/utils/customerHandoff'

const PAY = 'paytoken_ab12cd34'

describe('public handoff records', () => {
  it('keeps only customer-safe schedule fields and a real pay path', () => {
    expect(publicHandoffFromRecords({
      job: {
        status: 'scheduled',
        scheduledDate: '2026-12-21',
        arrivalWindow: '8–10 AM',
        serviceAddress: '12 Oak Ln',
        items: [{ name: 'Spring', price: 400 }],
        assigneeName: 'Tech',
      },
      payToken: PAY,
      fallbackAddress: 'ignored',
    })).toEqual({
      scheduledDate: '2026-12-21',
      arrivalWindow: '8–10 AM',
      serviceAddress: '12 Oak Ln',
      payPath: `/pay/${PAY}`,
    })
  })

  it('drops a cancelled visit, a bad date, and a junk pay token', () => {
    expect(publicHandoffFromRecords({
      job: { status: 'cancelled', scheduledDate: '2026-12-21', arrivalWindow: '8–10 AM', serviceAddress: '' },
      payToken: 'nope',
      fallbackAddress: '9 Pine St',
    })).toEqual({
      scheduledDate: '',
      arrivalWindow: '',
      serviceAddress: '9 Pine St',
      payPath: null,
    })
    expect(publicPayPath('short')).toBeNull()
  })
})

describe('customer confirmation state', () => {
  it('approved and unscheduled asks the office to lock in a time', () => {
    const state = customerConfirmation({
      optionName: 'High-Cycle',
      total: 1149,
      deposit: null,
      handoff: { scheduledDate: '', arrivalWindow: '', serviceAddress: '12 Oak Ln', payPath: null },
      phone: '469-555-0100',
    })
    expect(state).toMatchObject({
      option: 'High-Cycle',
      totalLabel: '$1,149',
      scheduled: false,
      showPayDeposit: false,
      next: UNSCHEDULED_NEXT,
      confirmedLabel: null,
    })
    expect(state.deposit).toBeNull()
  })

  it('approved with a deposit due offers Pay deposit when a pay link exists', () => {
    const state = customerConfirmation({
      optionName: 'High-Cycle',
      total: 1149,
      deposit: { amount: 200, due: 200 },
      handoff: { scheduledDate: '', arrivalWindow: '', serviceAddress: '12 Oak Ln', payPath: `/pay/${PAY}` },
    })
    expect(state.deposit).toBe('Deposit due $200')
    expect(state.depositDue).toBe(true)
    expect(state.showPayDeposit).toBe(true)
    expect(state.payPath).toBe(`/pay/${PAY}`)
    expect(state.next).toBe(UNSCHEDULED_NEXT)
  })

  it('approved and scheduled shows the confirmed appointment, not the waiting copy', () => {
    const state = customerConfirmation({
      optionName: 'High-Cycle',
      total: 1149,
      deposit: { amount: 200, due: 0 },
      handoff: {
        scheduledDate: '2026-12-21',
        arrivalWindow: '10 AM–12 PM',
        serviceAddress: '12 Oak Ln, Garland',
        payPath: `/pay/${PAY}`,
      },
      phone: '469-555-0100',
    })
    expect(state.scheduled).toBe(true)
    expect(state.confirmedLabel).toBe('Confirmed')
    expect(state.dateLabel).toMatch(/December 21, 2026/)
    expect(state.windowLabel).toBe('10 AM–12 PM')
    expect(state.address).toBe('12 Oak Ln, Garland')
    expect(state.deposit).toBe('Deposit $200 received')
    expect(state.showPayDeposit).toBe(false)
    expect(state.next).toBe('')
  })

  it('names chosen add-ons under the approved total, without prices', () => {
    const named = customerConfirmation({
      optionName: 'High-Cycle',
      total: 678,
      addOnNames: ['New rollers'],
      addOnIds: ['rollers'],
    })
    expect(named.totalLabel).toBe('$678')
    expect(named.addOnNote).toBe('Includes New rollers')
    expect(named.addOnNote).not.toMatch(/\$/)
    expect(addOnNote([], ['rollers'])).toBe(INCLUDES_ADDONS_LABEL)
    expect(addOnNote(['New rollers', 'Tune-up'])).toBe('Includes New rollers, Tune-up')
    expect(addOnNote([], [])).toBeNull()
  })
})

describe('calendar links', () => {
  const stamp = new Date('2026-12-19T16:00:00.000Z')
  const event = {
    title: 'Example Co visit',
    date: '2026-12-21',
    window: '8–10 AM',
    location: '12 Oak Ln, Garland',
    description: 'Arrival window 8–10 AM',
    uid: 'visit-test@example',
    stamp,
  }

  it('parses the stored arrival windows into start and end minutes', () => {
    expect(arrivalBounds('8–10 AM')).toEqual({ startMin: 8 * 60, endMin: 10 * 60 })
    expect(arrivalBounds('10 AM–12 PM')).toEqual({ startMin: 10 * 60, endMin: 12 * 60 })
    expect(arrivalBounds('12–2 PM')).toEqual({ startMin: 12 * 60, endMin: 14 * 60 })
    expect(arrivalBounds('anytime')).toBeNull()
  })

  it('writes a timed .ics event for a dated window', () => {
    const ics = appointmentIcs(event)
    expect(ics).toContain('BEGIN:VCALENDAR')
    expect(ics).toContain('DTSTART:20261221T080000')
    expect(ics).toContain('DTEND:20261221T100000')
    expect(ics).toContain('SUMMARY:Example Co visit')
    expect(ics).toContain('LOCATION:12 Oak Ln\\, Garland')
    expect(ics).toContain('UID:visit-test@example')
    expect(ics).not.toMatch(/Stripe|PayPal/i)
  })

  it('falls back to an all-day event when there is no window, and builds a Google Calendar URL', () => {
    const ics = appointmentIcs({ ...event, window: '' })
    expect(ics).toContain('DTSTART;VALUE=DATE:20261221')
    expect(ics).toContain('DTEND;VALUE=DATE:20261222')
    const url = googleCalendarUrl(event)
    expect(url.startsWith('https://calendar.google.com/calendar/render?')).toBe(true)
    expect(url).toContain('action=TEMPLATE')
    expect(url).toMatch(/dates=20261221T080000(%2F|\/)20261221T100000/)
    expect(decodeURIComponent(url.replace(/\+/g, ' '))).toContain('12 Oak Ln, Garland')
    expect(appointmentIcs({ ...event, date: '' })).toBe('')
    expect(googleCalendarUrl({ ...event, date: 'nope' })).toBe('')
  })
})

describe('customer copy guardrails', () => {
  it('keeps confirmation copy to the approved option, total, and deposit', () => {
    const state = customerConfirmation({
      optionName: 'High-Cycle',
      total: 1149,
      deposit: { amount: 200, due: 150 },
      handoff: { scheduledDate: '', arrivalWindow: '', serviceAddress: '', payPath: `/pay/${PAY}` },
    })
    const copy = confirmationCopyBlob(state)
    expect(copy).toContain('High-Cycle')
    expect(copy).toContain('$1,149')
    expect(copy).toContain('Deposit $150 still due')
    expect(copy).toContain(PAY_DEPOSIT_LABEL)
    expect(copy).not.toMatch(/\$400|line price|Spring replacement/i)
    expect(copy).not.toMatch(/Stripe|PayPal|Square|Housecall|supplier/i)
    expect(customerCopyIsSafe(copy)).toBe(true)
    expect(customerCopyIsSafe('Pay with Stripe')).toBe(false)
    expect(ADD_TO_CALENDAR_LABEL).toBe('Add to calendar')
  })

  it('keeps the confirmation UI free of provider names and per-line prices', () => {
    const root = join(__dirname, '../..')
    const card = readFileSync(join(root, 'app/components/CustomerHandoff.vue'), 'utf8')
    const quote = readFileSync(join(root, 'app/components/QuoteDocument.vue'), 'utf8')
    expect(card).toContain('PAY_DEPOSIT_LABEL')
    expect(card).toContain('ADD_TO_CALENDAR_LABEL')
    expect(card).toContain('GETTING_THERE_LABEL')
    expect(card).toContain('data-testid="pay-deposit"')
    expect(card).toContain('data-testid="calendar-sheet"')
    expect(card).toContain('APPLE_OUTLOOK_CALENDAR_LABEL')
    expect(card).toContain('data-testid="calendar-ics"')
    expect(card).toContain('class="row-btn"')
    expect(card).toContain('max-width: 320px')
    expect(card).toContain('text-wrap: balance')
    expect(card).toContain('white-space: nowrap')
    expect(card).toContain('inPerson')
    expect(card).not.toMatch(/Stripe|PayPal|Housecall|supplier/i)
    expect(card).not.toMatch(/money\(it\./)
    expect(quote).toContain('CustomerHandoff')
    expect(quote).toContain('data-testid="approval-total"')
    expect(quote).toContain(':in-person="mode === \'device\'"')
    expect(quote).toContain('locked: !!approved')
    expect(quote).toContain('.addon.locked { cursor: default')
    expect(APPLE_OUTLOOK_CALENDAR_LABEL).toBe('Apple Calendar / Outlook (.ics)')
  })
})
