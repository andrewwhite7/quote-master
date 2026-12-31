import {
  isGarageTrade,
  normalizeTrade,
  springCalculatorRedirect,
  tradeCopy,
  visibleCatalog,
  visibleTemplates,
  type Trade,
} from '~/utils/trade'
import type { CatalogItem, Template } from '~/utils/types'

/** Central trade gate. Screens read this instead of checking trade themselves. */
export function useTrade() {
  const { session } = useSession()
  const trade = computed<Trade>(() => normalizeTrade(session.member?.trade))
  const garage = computed(() => isGarageTrade(trade.value))
  const copy = computed(() => tradeCopy(trade.value))
  const showSpringCalculator = garage
  const canChangeTrade = computed(() => session.member?.role === 'owner')

  function catalogForTrade<T extends Pick<CatalogItem, 'id'>>(catalog: T[]): T[] {
    return visibleCatalog(catalog, trade.value)
  }
  function templatesForTrade<T extends Pick<Template, 'id'>>(templates: T[]): T[] {
    return visibleTemplates(templates, trade.value)
  }
  function redirectIfHidden(path: string) {
    return springCalculatorRedirect(path, trade.value)
  }

  return {
    trade,
    garage,
    copy,
    showSpringCalculator,
    canChangeTrade,
    catalogForTrade,
    templatesForTrade,
    redirectIfHidden,
  }
}
