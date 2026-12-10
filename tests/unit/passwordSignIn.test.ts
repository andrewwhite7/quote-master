import { describe, expect, it } from 'vitest'
import { passwordSignInMessage } from '../../app/utils/passwordSignIn'

describe('password sign-in copy', () => {
  it('turns a wrong password into a plain sentence', () => {
    expect(passwordSignInMessage('Invalid login credentials')).toBe("That email or password isn't right. Try again or use an email code.")
    expect(passwordSignInMessage('Invalid credentials', 'invalid_credentials')).toBe("That email or password isn't right. Try again or use an email code.")
    expect(passwordSignInMessage('Signups not allowed for this instance', 'signup_disabled')).toBe("That email or password isn't right. Try again or use an email code.")
  })

  it('explains an unconfirmed email and a rate limit', () => {
    expect(passwordSignInMessage('Email not confirmed')).toBe('Confirm your email first, then try the password again.')
    expect(passwordSignInMessage('For security purposes, you can only request this after 20 seconds.')).toMatch(/Wait a minute/)
  })

  it('does not offer a reset or a new account', () => {
    for (const raw of ['Invalid login credentials', 'Email not confirmed', 'something unexpected', '']) {
      const copy = passwordSignInMessage(raw)
      expect(copy).not.toMatch(/forgot|sign up|signup|create an account|reset/i)
    }
  })
})
