export default defineEventHandler(async (event) => {
  const token = getRouterParam(event, 'token') ?? ''
  const { link, row } = await invoiceForToken(token)
  const body = await readBody<{ amount?: number, kind?: string }>(event).catch(() => null)
  const session = await invoiceCheckout(event, link, row, body, token)
  if (!session.url) throw createError({ statusCode: 502, statusMessage: 'Card payment didn’t start. Please try again.' })
  return { url: session.url }
})
