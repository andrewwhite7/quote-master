import { companyTimeZone } from '../../shared/utils/companyTime'

/** Company time zone for notification and activity stamps. */
export function useCompanyTimeZone() {
  const { state } = useStore()
  return computed(() => companyTimeZone(state.settings.timeZone))
}
