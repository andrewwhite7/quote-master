// Empty-list and empty-search copy. Pages stay in charge of the buttons;
// this file decides which state to show, what it says, and which action a
// role is allowed to see.

export type EmptyRole = {
  manage: boolean
  revenue: boolean
}

export type ListEmptyKind = 'list' | 'empty' | 'filtered'

export type EmptyAction = {
  label: string
  to?: string
}

export type EmptyCopy = {
  icon: string
  title: string
  body: string
  action: EmptyAction | null
}

export type FilteredCopy = {
  icon: string
  title: string
  body: string
  actionLabel: 'Clear search' | 'Reset filters'
}

export type ListKey = 'quotes' | 'jobs' | 'customers' | 'invoices' | 'templates' | 'pricebook' | 'today'

const SEARCH_ICON = 'i-lucide-search-x'

/** True empty list vs search/filter miss vs a list that still has rows. */
export function listEmptyKind(opts: { total: number, visible: number, query?: string, filtered?: boolean }): ListEmptyKind {
  const visible = Number.isFinite(opts.visible) ? Math.max(0, Math.floor(opts.visible)) : 0
  const total = Number.isFinite(opts.total) ? Math.max(0, Math.floor(opts.total)) : 0
  if (visible > 0) return 'list'
  if (total <= 0) return 'empty'
  return 'filtered'
}

export function filteredEmptyCopy(opts: { query?: string, noun: string, hasFilters?: boolean }): FilteredCopy {
  const query = (opts.query ?? '').trim()
  const noun = opts.noun.trim() || 'items'
  if (query) {
    return {
      icon: SEARCH_ICON,
      title: `No matches for “${query}”`,
      body: `Nothing in ${noun} matches that search.`,
      actionLabel: 'Clear search',
    }
  }
  return {
    icon: SEARCH_ICON,
    title: `No ${noun} match`,
    body: opts.hasFilters === false
      ? `Nothing in ${noun} is showing right now.`
      : 'Try a different filter, or reset to see everything.',
    actionLabel: opts.hasFilters === false ? 'Clear search' : 'Reset filters',
  }
}

const LIST_COPY: Record<ListKey, Omit<EmptyCopy, 'action'> & { actionLabel: string, actionTo?: string }> = {
  quotes: {
    icon: 'i-lucide-file-text',
    title: 'Write your first quote',
    body: 'Pick a template and your good / better / best options load in one tap.',
    actionLabel: 'New quote',
  },
  jobs: {
    icon: 'i-lucide-calendar',
    title: 'No jobs yet',
    body: 'Create one from an approved quote, or start a service call here.',
    actionLabel: 'New job',
    actionTo: '/jobs/new',
  },
  customers: {
    icon: 'i-lucide-contact',
    title: 'No customers yet',
    body: 'Customers save automatically when you type them on a quote. You can also add one here.',
    actionLabel: 'Add customer',
  },
  invoices: {
    icon: 'i-lucide-receipt',
    title: 'No invoices yet',
    body: 'Invoices show up here when a job is completed. Quick bill is for work you’ve already done.',
    actionLabel: 'Quick bill',
    actionTo: '/invoices/quick-bill',
  },
  templates: {
    icon: 'i-lucide-files',
    title: 'No templates yet',
    body: 'Save a common repair once and reuse it on every estimate.',
    actionLabel: 'New template',
  },
  pricebook: {
    icon: 'i-lucide-book-open',
    title: 'Your pricebook is empty',
    body: 'Add the parts, labor and packages you sell. Give an item options (sizes, grades) when the price depends on them.',
    actionLabel: 'Add first item',
  },
  today: {
    icon: 'i-lucide-sun',
    title: 'No jobs scheduled today',
    body: 'Jobs with a date for today show up on this schedule.',
    actionLabel: 'Schedule a job',
    actionTo: '/jobs/new',
  },
}

/** Owner-only import stays off this helper: admins manage the book, owners import. */
export function emptyListAction(list: ListKey, role: EmptyRole): EmptyAction | null {
  if (list === 'invoices' && !role.revenue) return null
  if ((list === 'templates' || list === 'pricebook') && !role.manage) return null
  const copy = LIST_COPY[list]
  return copy.actionTo ? { label: copy.actionLabel, to: copy.actionTo } : { label: copy.actionLabel }
}

export function emptyListCopy(list: ListKey, role: EmptyRole): EmptyCopy {
  const copy = LIST_COPY[list]
  return {
    icon: copy.icon,
    title: copy.title,
    body: copy.body,
    action: emptyListAction(list, role),
  }
}

export function todayEmptyCopy(opts: {
  tech: boolean
  mineOnly: boolean
  unscheduled: number
}): EmptyCopy {
  if (opts.tech) {
    return {
      icon: 'i-lucide-sun',
      title: 'No jobs for you today',
      body: 'Assigned jobs with today’s date show up here.',
      action: { label: 'New job', to: '/jobs/new' },
    }
  }
  if (opts.mineOnly) {
    return {
      icon: 'i-lucide-sun',
      title: 'No jobs assigned to you today',
      body: 'Jobs assigned to you with today’s date show up here.',
      action: { label: 'Show everyone' },
    }
  }
  const unscheduled = Number.isFinite(opts.unscheduled) ? Math.max(0, Math.floor(opts.unscheduled)) : 0
  if (unscheduled > 0) {
    return {
      icon: 'i-lucide-calendar',
      title: 'No jobs scheduled today',
      body: unscheduled === 1
        ? 'One job still needs a date. Schedule it so the work doesn’t slip.'
        : `${unscheduled} jobs still need a date. Schedule them so the work doesn’t slip.`,
      action: { label: 'See unscheduled', to: '/jobs?filter=unscheduled' },
    }
  }
  return emptyListCopy('today', { manage: true, revenue: true })
}

export function pickerEmptyCopy(opts: {
  kind: 'customers' | 'catalog' | 'quotes' | 'search'
  total: number
  query?: string
  hasFilters?: boolean
  manage?: boolean
}): EmptyCopy {
  const query = (opts.query ?? '').trim()
  if (opts.total > 0) {
    const noun = opts.kind === 'customers' ? 'customers'
      : opts.kind === 'catalog' ? 'pricebook items'
        : opts.kind === 'quotes' ? 'quotes'
          : 'results'
    const filtered = filteredEmptyCopy({ query, noun, hasFilters: opts.hasFilters ?? !query })
    return {
      icon: filtered.icon,
      title: filtered.title,
      body: filtered.body,
      action: { label: filtered.actionLabel },
    }
  }
  if (opts.kind === 'customers') {
    return {
      icon: 'i-lucide-contact',
      title: 'No saved customers yet',
      body: 'Type a new customer on the quote, or add one from the Customers list.',
      action: { label: 'New customer' },
    }
  }
  if (opts.kind === 'catalog') {
    return {
      icon: 'i-lucide-book-open',
      title: 'Your pricebook is empty',
      body: opts.manage
        ? 'Add items in Pricebook, then pick them here.'
        : 'Ask the office to add items to the pricebook.',
      action: opts.manage ? { label: 'Open pricebook', to: '/pricebook' } : null,
    }
  }
  if (opts.kind === 'quotes') {
    return {
      icon: 'i-lucide-file-text',
      title: 'No quotes ready for a job',
      body: 'Approved or sent quotes without a job show up here.',
      action: { label: 'New quote', to: '/quotes?new=1' },
    }
  }
  return {
    icon: SEARCH_ICON,
    title: 'Nothing to search yet',
    body: 'Customers, quotes, and jobs show up here once you add them.',
    action: null,
  }
}
