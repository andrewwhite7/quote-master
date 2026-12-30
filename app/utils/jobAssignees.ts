// Job assignees. A job may have several equal techs. Older jobs only stored
// assigneeId / assigneeName; those read as a one-item list. Writes always
// keep the first assignee in the old fields so older clients keep working.

export interface JobAssigneeFields {
  assigneeId?: unknown
  assigneeName?: unknown
  assigneeIds?: unknown
  assigneeNames?: unknown
}

function trimId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = trimId(item)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * Assignee ids for a job. A non-empty assigneeIds array wins. An empty
 * array means unassigned. Missing assigneeIds falls back to assigneeId.
 * If an older client later changes only assigneeId, that id is included
 * so access checks still see the person the old field names.
 */
export function jobAssigneeIds(job: JobAssigneeFields | null | undefined): string[] {
  if (!job) return []
  const legacy = trimId(job.assigneeId)
  if (Array.isArray(job.assigneeIds)) {
    const ids = stringList(job.assigneeIds)
    if (legacy && !ids.includes(legacy)) ids.push(legacy)
    return ids
  }
  return legacy ? [legacy] : []
}

/** Display names aligned with jobAssigneeIds. Missing names stay blank. */
export function jobAssigneeNames(job: JobAssigneeFields | null | undefined): string[] {
  const ids = jobAssigneeIds(job)
  if (!ids.length) return []
  const storedIds = Array.isArray(job?.assigneeIds) ? stringList(job!.assigneeIds) : []
  const storedNames = Array.isArray(job?.assigneeNames)
    ? job!.assigneeNames.map((n) => (typeof n === 'string' ? n.trim() : ''))
    : []
  const legacyId = trimId(job?.assigneeId)
  const legacyName = typeof job?.assigneeName === 'string' ? job.assigneeName.trim() : ''
  return ids.map((id, i) => {
    const storedIndex = storedIds.indexOf(id)
    if (storedIndex >= 0 && storedNames[storedIndex]) return storedNames[storedIndex]!
    if (id === legacyId && legacyName) return legacyName
    if (!storedIds.length && i === 0 && legacyName) return legacyName
    return ''
  })
}

export function jobIsUnassigned(job: JobAssigneeFields | null | undefined): boolean {
  return jobAssigneeIds(job).length === 0
}

export function jobHasAssignee(job: JobAssigneeFields | null | undefined, userId: string): boolean {
  const id = trimId(userId)
  return !!id && jobAssigneeIds(job).includes(id)
}

/** Comma-separated names for cards, detail, and customer emails. */
export function formatJobAssignees(job: JobAssigneeFields | null | undefined, fallback = 'Unassigned'): string {
  const names = jobAssigneeNames(job).map((n) => n.trim()).filter(Boolean)
  if (names.length) return names.join(', ')
  const legacy = typeof job?.assigneeName === 'string' ? job.assigneeName.trim() : ''
  if (legacy) return legacy
  const ids = jobAssigneeIds(job)
  if (!ids.length) return fallback
  return ids.length === 1 ? fallback : `${ids.length} assigned`
}

/** Write both the array fields and the first-assignee back-compat fields. */
export function writeJobAssignees<T extends JobAssigneeFields>(
  job: T,
  ids: readonly string[],
  names: readonly string[] = [],
): T {
  const cleanIds: string[] = []
  const cleanNames: string[] = []
  const seen = new Set<string>()
  ids.forEach((raw, i) => {
    const id = trimId(raw)
    if (!id || seen.has(id)) return
    seen.add(id)
    cleanIds.push(id)
    cleanNames.push(typeof names[i] === 'string' ? names[i]!.trim() : '')
  })
  job.assigneeIds = cleanIds
  job.assigneeNames = cleanNames
  job.assigneeId = cleanIds[0] ?? ''
  job.assigneeName = cleanNames[0] ?? ''
  return job
}

/** Server/JSON helper: true when this user is one of the job's assignees. */
export function dataHasAssignee(data: unknown, userId: string): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  return jobHasAssignee(data as JobAssigneeFields, userId)
}

export const TECH_CREW_LOCKED = 'Only the owner can change who\'s on this job.'

/** Copy the saved crew onto a tech write so a local crew edit never uploads. */
export function keepSavedAssignees<T extends JobAssigneeFields>(job: T, saved: JobAssigneeFields | null | undefined): T {
  if (!saved) return job
  return writeJobAssignees(job, jobAssigneeIds(saved), jobAssigneeNames(saved))
}
