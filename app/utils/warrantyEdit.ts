// Office warranty create/edit checks. The same rules run on the server
// (warranty_record_problem) so a blank part, a blank start date, or a
// zero/negative term cannot be stored even if the form is bypassed.
import type { WarrantyComponent, WarrantyRecord } from './types'
import type { WarrantyComponentDraft } from './warranty'

const DAY = /^\d{4}-\d{2}-\d{2}$/

export function warrantyStartProblem(startDate: string | undefined | null): string | null {
  const value = (startDate || '').trim()
  if (!value) return 'Add the start date.'
  if (!DAY.test(value)) return 'Enter a start date like 2026-12-31.'
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) return 'Enter a real start date.'
  if (y! < 1990) return 'Enter a start date after 1990.'
  return null
}

export function warrantyDraftProblem(drafts: WarrantyComponentDraft[], startDate: string): string | null {
  const start = warrantyStartProblem(startDate)
  if (start) return start
  if (!drafts.length) return 'Add at least one part.'
  for (const draft of drafts) {
    if (!draft.label.trim()) return 'Every part needs a name.'
    if (draft.mode === 'months') {
      const months = Number(draft.months)
      if (!Number.isFinite(months) || months < 0) return 'Term must be a positive whole number of months, or Lifetime.'
      if (!Number.isInteger(months) || months <= 0) return 'Term must be a positive whole number of months, or Lifetime.'
    }
  }
  return null
}

export function warrantyRecordProblem(record: Pick<WarrantyRecord, 'startDate' | 'components'> | null | undefined): string | null {
  if (!record) return 'Warranty record is missing.'
  const start = warrantyStartProblem(record.startDate)
  if (start) return start
  const components = Array.isArray(record.components) ? record.components : []
  if (!components.length) return 'Add at least one part.'
  for (const component of components) {
    const problem = warrantyComponentProblem(component)
    if (problem) return problem
  }
  return null
}

function warrantyComponentProblem(component: WarrantyComponent): string | null {
  if (!(component.label || '').trim()) return 'Every part needs a name.'
  if (component.coverage === 'none' || component.coverage === 'manufacturer') return null
  if (component.lifetime || component.termMonths === null) return null
  const months = Number(component.termMonths)
  if (!Number.isInteger(months) || months <= 0) return 'Term must be a positive whole number of months, or Lifetime.'
  return null
}
