import { describe, expect, it } from 'vitest'
import { teamInviteEmail, teamInviteLoginUrl, teamInviteRoleLabel } from '../../server/utils/teamInvite'

describe('team invite email', () => {
  it('names the company and role, and links to the prefilled login URL', () => {
    const mail = teamInviteEmail({
      company: 'North Ridge Doors',
      role: 'tech',
      email: 'mike+crew@example.com',
      origin: 'https://dev.squatchflow.com/',
      orgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    })
    const url = 'https://dev.squatchflow.com/login?email=mike%2Bcrew%40example.com&org=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    expect(teamInviteRoleLabel('tech')).toBe('Tech')
    expect(teamInviteRoleLabel('admin')).toBe('Admin')
    expect(teamInviteLoginUrl('https://dev.squatchflow.com/', 'mike+crew@example.com', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe(url)
    expect(mail.url).toBe(url)
    expect(mail.subject).toBe("You've been added to North Ridge Doors on SquatchFlow")
    expect(mail.text).toContain('North Ridge Doors')
    expect(mail.text).toContain('as a Tech')
    expect(mail.text).toContain('one-time email code')
    expect(mail.text).toContain('No password needed')
    expect(mail.text).toContain(url)
    expect(mail.html).toContain('SquatchFlow')
    expect(mail.html).toContain('North Ridge Doors')
    expect(mail.html).toContain('as a Tech')
    expect(mail.html).toContain('Sign in to SquatchFlow')
    expect(mail.html).toContain(url.replaceAll('&', '&amp;'))
    expect(mail.html).not.toMatch(/true\s*safe/i)
    expect(mail.text).not.toMatch(/true\s*safe/i)
  })

  it('escapes the company name in HTML and labels an Admin invite', () => {
    const mail = teamInviteEmail({
      company: 'A & B <Doors>',
      role: 'admin',
      email: 'pat@example.com',
      origin: 'https://app.squatchflow.com',
    })
    expect(mail.subject).toContain('A & B <Doors>')
    expect(mail.html).toContain('A &amp; B &lt;Doors&gt;')
    expect(mail.html).not.toContain('A & B <Doors>')
    expect(mail.html).toContain('as an Admin')
    expect(mail.text).toContain('as an Admin')
    expect(mail.subject).toBe("You've been added to A & B <Doors> on SquatchFlow")
    expect(mail.url).toBe('https://app.squatchflow.com/login?email=pat%40example.com')
    expect(teamInviteLoginUrl('https://app.squatchflow.com', 'pat@example.com', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'))
      .toBe('https://app.squatchflow.com/login?email=pat%40example.com&org=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
  })
})
