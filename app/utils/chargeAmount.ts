// Charge-screen amount checks and the offline copy shown instead of a raw fetch error.

export function chargeAmountProblem(value: unknown, balance: number): string {
  if (value === '' || value === null || value === undefined) return 'Enter an amount to charge.'
  if (typeof value === 'string' && value.trim() === '') return 'Enter an amount to charge.'
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n)) return 'Enter a valid dollar amount.'
  if (!(n > 0)) return 'Amount must be more than zero.'
  if (n < 0.5) return 'Card charges must be at least $0.50.'
  if (n > balance) return `That's more than the ${balance.toFixed(2)} still due.`
  if (Math.round(n * 100) / 100 !== n) return 'Use dollars and cents only, like 12.50.'
  return ''
}

export function isChargeFetchFailure(message: string): boolean {
  return /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(message)
}

export function friendlyChargeError(message: string, online: boolean): string {
  if (!online || isChargeFetchFailure(message)) {
    return "You're offline. Card payments need a connection. Reconnect to continue."
  }
  return message
}
