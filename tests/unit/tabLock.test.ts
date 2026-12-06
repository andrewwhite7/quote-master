import { describe, expect, it } from 'vitest'
import { lockIsHeldOrPending } from '../../app/utils/tabLock'

describe('lock query before a channel fallback', () => {
  const name = 'qm-org'

  it('stays queued when the company lock is held or pending', () => {
    expect(lockIsHeldOrPending({ held: [{ name }], pending: [] }, name)).toBe(true)
    expect(lockIsHeldOrPending({ held: [], pending: [{ name }] }, name)).toBe(true)
  })

  it('does not treat a different lock, or an empty snapshot, as this company', () => {
    expect(lockIsHeldOrPending({ held: [{ name: 'qm-other' }], pending: [] }, name)).toBe(false)
    expect(lockIsHeldOrPending({ held: [], pending: [] }, name)).toBe(false)
    expect(lockIsHeldOrPending(undefined, name)).toBe(false)
  })
})
