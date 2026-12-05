/** A feature line that states a warranty term (the badge is the one place that term is shown). */
export function isWarrantyFeature(feature: string): boolean {
  return /\bwarrant/i.test(feature)
}

/**
 * Bullets the customer reads. When the option has a warranty badge, drop
 * bullets that restate a warranty so the badge and a bullet can't disagree
 * (a "5-year" badge next to a "2-year warranty" line). The wording of each
 * term is unchanged; the extra line is just not shown.
 */
export function visibleFeatures(option: { warranty?: string, features?: string[] } | null | undefined): string[] {
  const features = (option?.features ?? []).filter((f) => f.trim())
  if (!option?.warranty?.trim()) return features
  return features.filter((f) => !isWarrantyFeature(f))
}
