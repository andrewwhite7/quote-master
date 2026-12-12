// Email an invoice to the customer, with a Pay button to their pay link.
// Reads the invoice from the database (the app uploads it first).
// Body: { orgId, invoiceId, to? }  →  { to, url }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, invoiceId?: string, to?: string }>(event)
  const { orgId, invoiceId } = body ?? {}
  if (!isUuid(orgId) || typeof invoiceId !== 'string' || !invoiceId || invoiceId.length > 64) throw createError({ statusCode: 400, statusMessage: 'Missing invoice' })
  const { user, role } = await caller(event, orgId)
  if (role === 'tech') throw createError({ statusCode: 403, statusMessage: 'Only owners and admins can access invoices and payment links' })
  const { url, invoice } = await upsertPayLink(event, orgId, invoiceId, user.id)
  const inv = publicInvoice(invoice.number, invoice.data)
  const to = String(body?.to || invoice.data.customer?.email || '').trim()
  if (!isEmail(to)) throw createError({ statusCode: 400, statusMessage: 'Add the customer’s email first' })
  const org = await getOrg(orgId)
  const name = inv.customer.name.trim()
  const paid = inv.status === 'paid'
  const rows = inv.items.map((i) => `<tr><td style="padding:8px 0;border-top:1px solid #eef1f5">${esc(i.name)}${i.qty !== 1 ? ` <span style="color:#8a94a6">× ${esc(i.qty)}</span>` : ''}</td><td style="padding:8px 0;border-top:1px solid #eef1f5;text-align:right">${esc(usd(i.qty * i.price))}</td></tr>`).join('')
  const canPay = !paid && (await orgPaymentRoute(orgId)).kind !== 'none' && toCents(inv.balance) >= 50
  const payNow = inv.deposit && inv.deposit.due > 0 ? Math.min(inv.deposit.due, inv.balance) : inv.balance
  const payLabel = inv.deposit && inv.deposit.due > 0 ? `Pay deposit ${usd(payNow)}` : `Pay ${usd(inv.balance)}`
  const totals = `${inv.paidTotal > 0 ? `Paid so far: ${usd(inv.paidTotal)}\nBalance due: ${usd(inv.balance)}\n` : ''}${inv.deposit ? `Deposit requested: ${usd(inv.deposit.amount)}\n` : ''}`
  await sendEmail({
    orgId, qaSandbox: org.qaSandbox, to, fromName: org.business, replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
    subject: `${paid ? 'Receipt' : 'Invoice'} INV-${inv.number} from ${org.business} - ${usd(inv.total)}`,
    text: `Hi ${name || 'there'},\n\n${paid ? `Thanks for your payment. Here's your receipt for invoice INV-${inv.number}.` : `Here's your invoice INV-${inv.number} from ${org.business}.`}\n\n${inv.items.map((i) => `${i.name}${i.qty !== 1 ? ` x ${i.qty}` : ''}: ${usd(i.qty * i.price)}`).join('\n')}\nTotal: ${usd(inv.total)}
${totals}${paid ? 'Paid in full' : ''}\n\n${canPay ? `Pay online: ${url}` : `View it here: ${url}`}\n\nThanks,\n${org.business}\n${org.settings.phone ?? ''}`,
    html: emailLayout({ business: org.business, phone: org.settings.phone, website: org.settings.website, body: `
      <p style="margin:0 0 12px">Hi ${esc(name || 'there')},</p>
      <p style="margin:0 0 12px">${paid ? `Thanks for your payment. Here's your receipt for invoice <strong>INV-${esc(inv.number)}</strong>.` : `Here's your invoice <strong>INV-${esc(inv.number)}</strong>${inv.description ? ` for ${esc(inv.description)}` : ''}.`}</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:15px;margin:8px 0">${rows}
        <tr><td style="padding:10px 0;border-top:2px solid #1b3a5c;font-weight:800">Total${paid ? ' (paid)' : ''}</td><td style="padding:10px 0;border-top:2px solid #1b3a5c;text-align:right;font-weight:800">${esc(usd(inv.total))}</td></tr>
        ${inv.paidTotal > 0 && !paid ? `<tr><td style="padding:6px 0">Paid so far</td><td style="padding:6px 0;text-align:right">−${esc(usd(inv.paidTotal))}</td></tr><tr><td style="padding:6px 0;font-weight:800">Balance due</td><td style="padding:6px 0;text-align:right;font-weight:800">${esc(usd(inv.balance))}</td></tr>` : ''}
        ${inv.deposit && !paid ? `<tr><td colspan="2" style="padding:6px 0;color:#475467">Deposit requested: ${esc(usd(inv.deposit.amount))}${inv.deposit.due > 0 ? ` (${esc(usd(inv.deposit.due))} still to collect)` : ' (collected)'}</td></tr>` : ''}
      </table>
      ${canPay ? button(url, payLabel) : button(url, paid ? 'View receipt' : 'View invoice', '#1b3a5c')}
      <p style="margin:0;color:#475467">Thanks,<br>${esc(org.business)}<br>${esc(org.settings.phone ?? '')}</p>` }),
  })
  return { to, url }
})
