import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NOTIFICATION_KINDS,
  NOTIFICATION_SENDERS,
  isNotificationShipped,
} from '../../shared/utils/customerNotifications'

describe('customer email toggles only go live with a sender', () => {
  it('every shipped kind points at a sender file that exists', () => {
    for (const kind of NOTIFICATION_KINDS) {
      const { sender } = NOTIFICATION_SENDERS[kind]
      if (sender) expect(existsSync(resolve(__dirname, '../..', sender)), `${kind}: ${sender}`).toBe(true)
    }
  })

  it('day-before stays gated off until its sender ships', () => {
    expect(isNotificationShipped('day_before')).toBe(false)
  })
})
