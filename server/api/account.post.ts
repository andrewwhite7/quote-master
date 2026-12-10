import { deleteOwnAccount, signedInUser } from '../utils/deleteAccount'

// Delete the signed-in account only. Body: { confirm: 'DELETE', companyNames?: string[] }
// The user id is taken from the access token, never from the body.
export default defineEventHandler(async (event) => {
  const { user, db } = await signedInUser(event)
  const body = await readBody<{ confirm?: unknown, companyNames?: unknown }>(event)
  return deleteOwnAccount(db, user.id, body ?? {})
})
