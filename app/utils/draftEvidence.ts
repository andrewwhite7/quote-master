/** Owner-facing lines for a draft. Counts come from the server. This file does not invent them. */
export function draftEvidenceLines(evidence: {
  quotes?: {
    acceptedTogether?: number
    sentTogether?: number
    pickedTier?: string
    pickedCount?: number
  }
  jobs?: readonly { id: string }[]
}): string[] {
  const lines: string[] = []
  const accepted = evidence.quotes?.acceptedTogether ?? 0
  const sent = evidence.quotes?.sentTogether ?? 0
  const jobs = evidence.jobs?.length ?? 0
  if (accepted > 0) lines.push(`Seen together on ${accepted} accepted ${accepted === 1 ? 'quote' : 'quotes'}.`)
  if (sent > 0 && accepted > 0) lines.push(`Also seen together on ${sent} sent ${sent === 1 ? 'quote' : 'quotes'}.`)
  else if (sent > 0) lines.push(`Seen together on ${sent} sent ${sent === 1 ? 'quote' : 'quotes'}.`)
  const tier = evidence.quotes?.pickedTier?.trim()
  const picked = evidence.quotes?.pickedCount ?? 0
  if (tier && picked > 0) lines.push(`Customers picked ${tier} on ${picked} accepted ${picked === 1 ? 'quote' : 'quotes'}.`)
  if (jobs > 0) lines.push(`Seen together on ${jobs} imported ${jobs === 1 ? 'job' : 'jobs'}.`)
  return lines
}
