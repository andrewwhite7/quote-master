// Friendly copy for an existing account signing in with a password.
// This path never creates an account and never offers a reset.
// `code` is the Supabase auth error code (invalid_credentials, and so on).

export function passwordSignInMessage(raw: string, code = ''): string {
  const message = `${code} ${raw || ''}`
  if (/invalid_credentials|invalid login credentials|invalid credentials|invalid email or password|user_not_found|user not found|signup_disabled|signups not allowed/i.test(message)) {
    return "That email or password isn't right. Try again or use an email code."
  }
  if (/email_not_confirmed|email not confirmed/i.test(message)) {
    return 'Confirm your email first, then try the password again.'
  }
  if (/over_request_rate_limit|rate limit|too many requests|\bseconds\b/i.test(message)) {
    return 'Too many tries. Wait a minute and try again.'
  }
  if (/user_banned|\bbanned\b/i.test(message)) {
    return "This account can't sign in. Ask your admin."
  }
  return 'Could not sign in. Check your email and password and try again.'
}
