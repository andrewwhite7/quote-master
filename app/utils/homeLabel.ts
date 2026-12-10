export type HomeLabel = 'Today' | 'My Day'

/**
 * Name of the daily home. Techs see My Day. Owners, admins, and a signed-out
 * or still-loading session see Today. One rule for the page title and the nav.
 */
export function homeLabel(role: string | null | undefined): HomeLabel {
  return role === 'tech' ? 'My Day' : 'Today'
}
