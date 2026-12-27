import { button, emailLayout, esc } from './email'

export type InviteRole = 'admin' | 'tech'

export function teamInviteRoleLabel(role: InviteRole): 'Admin' | 'Tech' {
  return role === 'admin' ? 'Admin' : 'Tech'
}

/** Prefill the login screen with the invited address and the company they were added to. */
export function teamInviteLoginUrl(origin: string, email: string, orgId?: string): string {
  const base = `${origin.replace(/\/+$/, '')}/login?email=${encodeURIComponent(email)}`
  const org = String(orgId ?? '').trim()
  return org ? `${base}&org=${encodeURIComponent(org)}` : base
}

/** SquatchFlow-branded invite: company, role, and a sign-in link. No password. */
export function teamInviteEmail(o: { company: string, role: InviteRole, email: string, origin: string, orgId?: string }) {
  const company = o.company.replace(/\s+/g, ' ').trim() || 'your team'
  const role = teamInviteRoleLabel(o.role)
  const url = teamInviteLoginUrl(o.origin, o.email, o.orgId)
  const subject = `You've been added to ${company} on SquatchFlow`.slice(0, 200)
  const text = [
    `You've been added to ${company} on SquatchFlow as ${role === 'Admin' ? 'an' : 'a'} ${role}.`,
    '',
    'Tap the link to sign in, then enter the one-time email code we send you. No password needed.',
    '',
    url,
  ].join('\n')
  const html = emailLayout({
    business: 'SquatchFlow',
    body: `
      <p style="margin:0 0 12px">You've been added to <strong>${esc(company)}</strong> on SquatchFlow as ${role === 'Admin' ? 'an' : 'a'} ${esc(role)}.</p>
      <p style="margin:0 0 12px">Tap the button to sign in, then enter the one-time email code we send you. No password needed.</p>
      ${button(url, 'Sign in to SquatchFlow')}
      <p style="margin:0;color:#475467">Or open this link:<br><a href="${esc(url)}">${esc(url)}</a></p>`,
  })
  return { subject, text, html, url }
}
