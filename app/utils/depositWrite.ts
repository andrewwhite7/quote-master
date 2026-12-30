// Invoice deposit set/remove must not look saved when the server write fails.
// Offline edits stay on the device. An auth failure or a rejected upload
// restores the previous deposit and reports the error.

import type { Deposit, Invoice } from '~/utils/types'

export type DepositAction = 'set' | 'remove'

export interface DepositWriteStatus {
  state: string
  error: string
}

export function cloneDeposit(deposit?: Deposit): Deposit | undefined {
  return deposit ? { ...deposit } : undefined
}

export function restoreDeposit(inv: Invoice, previous: Deposit | undefined, previousUpdatedAt: string) {
  if (previous) inv.deposit = { ...previous }
  else delete inv.deposit
  inv.updatedAt = previousUpdatedAt
}

export function isAuthSyncError(message: string, extra?: { code?: unknown, status?: unknown }): boolean {
  const text = `${message} ${extra?.code ?? ''} ${extra?.status ?? ''}`.toLowerCase()
  return /\b401\b|jwt expired|invalid jwt|session expired|not authenticated|invalid claim|pgrst301|refresh_token/.test(text)
}

export function depositWriteMessage(action: DepositAction, auth: boolean): string {
  const verb = action === 'remove' ? 'remove' : 'save'
  if (auth) return `Couldn't ${verb} the deposit. Your session expired. Sign in again.`
  return action === 'remove'
    ? "Couldn't confirm the deposit was removed. Check this invoice and try again."
    : "Couldn't confirm the deposit was saved. Check this invoice and try again."
}

export async function persistDepositWrite(opts: {
  invoice: Invoice
  previous: Deposit | undefined
  previousUpdatedAt: string
  action: DepositAction
  run: () => Promise<void>
  status: () => DepositWriteStatus
  stillDirty: () => boolean
  refreshSession?: () => Promise<boolean>
  onLine?: () => boolean
}): Promise<{ ok: true } | { ok: false, message: string }> {
  const online = () => (opts.onLine ? opts.onLine() : (typeof navigator === 'undefined' || navigator.onLine !== false))

  const settled = () => {
    // status() is the company-wide sync engine, not this invoice. A clean
    // invoice uploaded even if some other record left the engine in error.
    if (!opts.stillDirty()) return 'ok' as const
    const st = opts.status()
    if (!online() || st.state === 'offline') return 'offline' as const
    if (st.state === 'error') return 'error' as const
    return 'dirty' as const
  }

  await opts.run()
  let outcome = settled()
  if (outcome === 'ok' || outcome === 'offline') return { ok: true }

  const auth = isAuthSyncError(opts.status().error)
  if (auth && opts.refreshSession) {
    const refreshed = await opts.refreshSession().catch(() => false)
    if (refreshed) {
      await opts.run()
      outcome = settled()
      if (outcome === 'ok' || outcome === 'offline') return { ok: true }
    }
  }

  restoreDeposit(opts.invoice, opts.previous, opts.previousUpdatedAt)
  return { ok: false, message: depositWriteMessage(opts.action, auth || isAuthSyncError(opts.status().error)) }
}
