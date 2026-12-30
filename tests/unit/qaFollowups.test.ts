import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { unsavedSignOutCount, signOutWarningText } from '../../app/utils/signOutWarning'

const job = readFileSync(new URL('../../app/pages/jobs/[id]/index.vue', import.meta.url), 'utf8')
const invoice = readFileSync(new URL('../../app/pages/invoices/[id].vue', import.meta.url), 'utf8')
const more = readFileSync(new URL('../../app/pages/more.vue', import.meta.url), 'utf8')
const charge = readFileSync(new URL('../../app/pages/charge.vue', import.meta.url), 'utf8')

describe('QA follow-ups from #573 and #575', () => {
  it('shows a loading mail state until finished-mail history has loaded', () => {
    expect(job).toContain('Checking send history')
    expect(job).toContain('mailLoaded')
    expect(job).toContain('v-if="!mailLoaded"')
  })

  it('leaves extra room under the money bar on job and invoice screens', () => {
    expect(job).toContain('+ 88px + var(--syncchip-h, 0px)')
    expect(invoice).toContain('+ 88px + var(--syncchip-h, 0px)')
  })

  it('opens the sign-out warning without waiting on sync.run()', () => {
    expect(more).toContain('signOutOpen.value = true')
    expect(more).not.toContain('await sync.run()')
    expect(unsavedSignOutCount({ pending: 1, stuck: 1 })).toBe(2)
    expect(signOutWarningText(1)).toContain("haven't uploaded yet")
  })

  it('shows why a charge amount is invalid and maps fetch failures', () => {
    expect(charge).toContain('charge-amount-problem')
    expect(charge).toContain('friendlyChargeError')
  })
})
