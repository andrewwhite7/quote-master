import { signedInUser, previewAccountDeletion } from '../utils/deleteAccount'

// What deleting the signed-in account would do. Auth required. The service
// role stays on the server; the client only receives names and the decision.
export default defineEventHandler(async (event) => {
  const { user, db } = await signedInUser(event)
  return previewAccountDeletion(db, user.id)
})
