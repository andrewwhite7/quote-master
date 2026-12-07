// Key for <NuxtPage>. The store generation re-mounts the open page when the
// store state is swapped (role/org change). The route path keeps Nuxt's
// default behaviour of giving each URL (e.g. /q/A vs /q/B) its own instance.
export function pageKeyFor(gen: number, route: { path: string }): string {
  return `${gen}:${route.path}`
}
