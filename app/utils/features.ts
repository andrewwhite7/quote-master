/**
 * A duration a warranty term would state: a digit or a word number next to
 * year/yr/month ("2-year", "6 months", "ten yr"), or the word "lifetime".
 * The number and the unit can sit anywhere in the line, not only beside "warranty".
 */
const WARRANTY_TERM = new RegExp(
  String.raw`\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s\-–—]*(?:years?|yrs?|months?)\b|\blifetime\b`,
  'i',
)

/**
 * A feature line that states a warranty term. The badge is the one place
 * that term is shown to the customer. A warranty mention with no term
 * ("Transferable warranty") is not one of these.
 */
export function isWarrantyFeature(feature: string): boolean {
  return /\bwarrant/i.test(feature) && WARRANTY_TERM.test(feature)
}

/**
 * Bullets the customer reads. When the option has a warranty badge, drop
 * bullets that state a warranty term so the badge and a bullet can't disagree
 * (a "5-year" badge next to a "2-year warranty" line). A warranty mention
 * with no term stays. The wording of each kept line is unchanged.
 */
export function visibleFeatures(option: { warranty?: string, features?: string[] } | null | undefined): string[] {
  const features = (option?.features ?? []).filter((f) => f.trim())
  if (!option?.warranty?.trim()) return features
  return features.filter((f) => !isWarrantyFeature(f))
}
