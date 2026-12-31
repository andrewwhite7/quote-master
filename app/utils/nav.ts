// The app's top-level places (docs/DESIGN-SYSTEM.md §5). Tabs on phones and
// iPad portrait: Today · Quotes · Jobs · Customers · More. The sidebar (iPad
// landscape, desktop) lists everything directly; "More" gathers the rest.

export interface NavItem {
  to: string
  label: string
  icon: string
  /** Shown as a bottom tab. */
  tab?: boolean
  /** Shown in the sidebar. */
  side?: boolean
  /** Listed on the More screen. */
  more?: boolean
  /** One line under the label on the More screen. */
  hint?: string
  match: (path: string) => boolean
}

const starts = (...prefixes: string[]) => (p: string) => prefixes.some((x) => p === x || p.startsWith(`${x}/`) || p.startsWith(`${x}?`))

/**
 * Places the person can open, given their role.
 * Techs land on the same screen, titled "My Day"; everyone else keeps "Today".
 */
export function navItems(can: { manage: boolean, revenue: boolean }, homeLabel: 'Today' | 'My Day' = 'Today', trade: unknown = 'garage_doors'): NavItem[] {
  const garage = trade !== 'other'
  const visitLabel = garage ? 'Due for a tune-up' : 'Due for a visit'
  const more: NavItem[] = [
    ...(can.revenue ? [
      { to: '/invoices', label: 'Invoices', icon: 'i-lucide-receipt', side: true, more: true, hint: 'Invoices and balances', match: starts('/invoices') },
      { to: '/reports', label: 'Reports', icon: 'i-lucide-chart-column', side: true, more: true, hint: 'Close rate, ticket, option mix', match: starts('/reports') },
    ] : []),
    ...(can.manage ? [
      { to: '/tune-up', label: visitLabel, icon: 'i-lucide-calendar-clock', side: true, more: true, hint: 'Past customers due for a visit', match: starts('/tune-up') },
      { to: '/pricebook', label: 'Pricebook', icon: 'i-lucide-book-open', side: true, more: true, hint: 'Items, prices and templates', match: starts('/pricebook', '/templates') },
    ] : []),
    ...(garage ? [{ to: '/spring-calculator', label: 'Spring calculator', icon: 'i-lucide-calculator', side: true, more: true, hint: 'Torsion springs: fit and cycle life', match: starts('/spring-calculator') }] : []),
    { to: '/team', label: 'Team', icon: 'i-lucide-users-round', side: true, more: true, hint: can.manage ? 'Add techs, change roles' : 'Who is on the team', match: starts('/team') },
    { to: '/warranties', label: 'Warranties', icon: 'i-lucide-shield-check', side: true, more: true, hint: 'Coverage lookup and claims', match: starts('/warranties') },
    { to: '/settings', label: 'Settings', icon: 'i-lucide-settings', side: true, more: true, hint: 'Business, brand, appearance, sync', match: starts('/settings', '/template-drafts') },
    { to: '/deleted', label: 'Recently deleted', icon: 'i-lucide-trash-2', side: true, more: true, hint: 'Bring back deleted items', match: starts('/deleted') },
  ]
  return [
    { to: '/', label: homeLabel, icon: 'i-lucide-house', tab: true, side: true, match: (p) => p === '/' },
    { to: '/quotes', label: 'Quotes', icon: 'i-lucide-file-text', tab: true, side: true, match: starts('/quotes', '/q') },
    { to: '/jobs', label: 'Jobs', icon: 'i-lucide-calendar', tab: true, side: true, match: starts('/jobs') },
    { to: '/customers', label: 'Customers', icon: 'i-lucide-contact', tab: true, side: true, match: starts('/customers', '/equipment') },
    { to: '/more', label: 'More', icon: 'i-lucide-ellipsis', tab: true, match: (p) => p === '/more' || more.some((m) => m.match(p)) },
    ...more,
  ]
}
