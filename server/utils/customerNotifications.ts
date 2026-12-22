import process from 'node:process'
import {
  isNotificationKind,
  quietHoursEndAt,
  readNotificationSettings,
  toggleForKind,
  type NotificationKind,
  type NotificationSettings,
} from '../../shared/utils/customerNotifications'
import { sendEmail, type EmailDelivery } from './email'

export type NotificationDecision =
  | { action: 'skip', reason: 'type-off' | 'qa-sandbox' | 'unknown-kind' }
  | { action: 'hold', until: string, reason: 'quiet-hours' }
  | { action: 'send' }

export interface DecideNotificationInput {
  settings: unknown
  kind: unknown
  at?: Date
  qaSandbox: boolean
  /** Defaults to process.env.EMAIL_REDIRECT_TO. */
  redirectTo?: string
}

/**
 * Decide skip / hold / send for one automatic customer email.
 * Does not send mail and never calls Resend.
 */
export function decideCustomerNotification(input: DecideNotificationInput): NotificationDecision {
  if (!isNotificationKind(input.kind)) return { action: 'skip', reason: 'unknown-kind' }
  const settings = readNotificationSettings(input.settings)
  if (!toggleForKind(settings, input.kind)) return { action: 'skip', reason: 'type-off' }

  const redirect = (input.redirectTo ?? process.env.EMAIL_REDIRECT_TO)?.trim() ?? ''
  // A QA sandbox company never emails the customer. Redirect is handled later
  // by sendEmail; with no redirect the send is skipped and Resend is not called.
  if (input.qaSandbox && !redirect) return { action: 'skip', reason: 'qa-sandbox' }

  const at = input.at ?? new Date()
  const holdUntil = quietHoursEndAt(at, settings)
  if (holdUntil) return { action: 'hold', until: holdUntil.toISOString(), reason: 'quiet-hours' }
  return { action: 'send' }
}

export interface SendNotificationEmailInput {
  orgId: string
  qaSandbox: boolean
  settings: unknown
  kind: NotificationKind
  at?: Date
  to: string
  subject: string
  text: string
  html?: string
  fromName: string
  replyTo?: string
  redirectTo?: string
}

export type SendNotificationResult =
  | NotificationDecision
  | { action: 'send', id: string, delivery: EmailDelivery }

/**
 * Gate, then send through the existing sendEmail path. Slice 1 does not
 * compose customer copy; later slices pass the finished message in.
 * When EMAIL_REDIRECT_TO is set, sendEmail rewrites the recipient.
 */
export async function sendCustomerNotificationEmail(opts: SendNotificationEmailInput): Promise<SendNotificationResult> {
  const decision = decideCustomerNotification({
    settings: opts.settings,
    kind: opts.kind,
    at: opts.at,
    qaSandbox: opts.qaSandbox,
    redirectTo: opts.redirectTo,
  })
  if (decision.action !== 'send') return decision
  const mailed = await sendEmail({
    orgId: opts.orgId,
    qaSandbox: opts.qaSandbox,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    html: opts.html,
    fromName: opts.fromName,
    replyTo: opts.replyTo,
  })
  return { action: 'send', id: mailed.id, delivery: mailed.delivery }
}

export function notificationSettingsFromOrg(settings: unknown): NotificationSettings {
  return readNotificationSettings(settings)
}
