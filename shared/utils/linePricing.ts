export interface LineDiscount {
  type: 'amount' | 'percent'
  value: number
}

interface PricedLine {
  price: number
  qty: number
  discount?: LineDiscount
}

const grossCents = (line: PricedLine) => Math.round(line.qty * line.price * 100)

export function discountProblem(line: PricedLine): string | null {
  const d = line.discount
  if (d === undefined) return null
  if (!d || !['amount', 'percent'].includes(d.type) || !Number.isFinite(d.value) || d.value < 0)
    return 'Enter a non-negative discount.'
  if (d.type === 'percent') return d.value > 100 ? 'Discount cannot exceed 100%.' : null
  const cents = Math.round(d.value * 100)
  if (!Number.isSafeInteger(cents) || cents / 100 !== d.value) return 'Enter dollars and cents.'
  return cents > grossCents(line) ? 'Discount cannot exceed the line total.' : null
}

// A fixed discount applies once to the whole line. Round the savings once.
export function lineNet(line: PricedLine): number {
  const d = line.discount
  if (!d || discountProblem(line)) return (Number(line.qty) || 0) * (Number(line.price) || 0)
  const gross = grossCents(line)
  const off = Math.round(d.type === 'percent' ? gross * d.value / 100 : d.value * 100)
  return (gross - off) / 100
}

export function netTotal(items: PricedLine[]) {
  const total = items.reduce((sum, item) => sum + lineNet(item), 0)
  return items.some(item => item.discount) ? Math.round(total * 100) / 100 : total
}

export function hasDiscount(options: { items?: { discount?: unknown }[] }[]) {
  return options.some(o => Array.isArray(o?.items) && o.items.some(i => i?.discount != null))
}
