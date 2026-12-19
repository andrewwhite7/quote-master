import type { QuoteStatus } from '~/utils/types'

/** Jobs list filters survive list ↔ detail remounts inside the split shell. */
export function useJobsBoardState() {
  const show = useState<'open' | 'all' | 'unscheduled'>('jobs-board-show', () => 'open')
  const search = useState('jobs-board-search', () => '')
  return { show, search }
}

export function useQuotesBoardState() {
  const search = useState('quotes-board-search', () => '')
  const filter = useState<QuoteStatus | 'all'>('quotes-board-filter', () => 'all')
  const editing = useState('quotes-board-editing', () => false)
  return { search, filter, editing }
}

export function useCustomersBoardState() {
  const search = useState('customers-board-search', () => '')
  return { search }
}
