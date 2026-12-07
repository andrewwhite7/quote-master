// One status system for the whole app (docs/DESIGN-SYSTEM.md 4.2): every
// status is a color, an icon and a word, so it never relies on color alone.
// Colors are Nuxt UI semantic colors and are the same for every company.
import type { Job, JobStatus, QuoteStatus } from './types'

export type StatusColor = 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'primary'
export interface StatusStyle { label: string, color: StatusColor, icon: string }

export const QUOTE_STATUS: Record<QuoteStatus | 'expired', StatusStyle> = {
  draft: { label: 'Draft', color: 'neutral', icon: 'i-lucide-file-pen' },
  sent: { label: 'Sent', color: 'info', icon: 'i-lucide-send' },
  approved: { label: 'Approved', color: 'success', icon: 'i-lucide-circle-check' },
  declined: { label: 'Declined', color: 'error', icon: 'i-lucide-circle-x' },
  expired: { label: 'Expired', color: 'neutral', icon: 'i-lucide-clock-alert' },
}

export const JOB_STATUS: Record<JobStatus | 'unscheduled', StatusStyle> = {
  unscheduled: { label: 'Not scheduled', color: 'warning', icon: 'i-lucide-calendar-x' },
  scheduled: { label: 'Scheduled', color: 'info', icon: 'i-lucide-calendar-check' },
  in_progress: { label: 'In progress', color: 'primary', icon: 'i-lucide-wrench' },
  completed: { label: 'Completed', color: 'neutral', icon: 'i-lucide-check' },
  invoiced: { label: 'Invoiced', color: 'warning', icon: 'i-lucide-receipt' },
  paid: { label: 'Paid', color: 'success', icon: 'i-lucide-badge-check' },
  cancelled: { label: 'Cancelled', color: 'neutral', icon: 'i-lucide-ban' },
}

export const INVOICE_STATUS: Record<'unpaid' | 'partial' | 'paid', StatusStyle> = {
  unpaid: { label: 'Unpaid', color: 'warning', icon: 'i-lucide-receipt' },
  partial: { label: 'Part paid', color: 'warning', icon: 'i-lucide-circle-dollar-sign' },
  paid: { label: 'Paid', color: 'success', icon: 'i-lucide-badge-check' },
}

export type WarrantyStatusKey = 'covered' | 'lifetime' | 'expiring' | 'expired' | 'none' | 'manufacturer' | 'superseded' | 'voided'

export const WARRANTY_STATUS: Record<WarrantyStatusKey, StatusStyle> = {
  covered: { label: 'Covered', color: 'success', icon: 'i-lucide-shield-check' },
  lifetime: { label: 'Lifetime', color: 'success', icon: 'i-lucide-infinity' },
  expiring: { label: 'Expiring soon', color: 'warning', icon: 'i-lucide-clock-alert' },
  expired: { label: 'Expired', color: 'neutral', icon: 'i-lucide-shield-off' },
  none: { label: 'No warranty', color: 'neutral', icon: 'i-lucide-shield-x' },
  manufacturer: { label: 'Manufacturer', color: 'info', icon: 'i-lucide-factory' },
  superseded: { label: 'Replaced', color: 'neutral', icon: 'i-lucide-replace' },
  voided: { label: 'Voided', color: 'error', icon: 'i-lucide-ban' },
}

/** A job's status, with "Not scheduled" for a scheduled job that has no date yet. */
export const jobStatus = (j: Pick<Job, 'status' | 'scheduledDate'>): StatusStyle =>
  j.status === 'scheduled' && !j.scheduledDate ? JOB_STATUS.unscheduled : JOB_STATUS[j.status]
