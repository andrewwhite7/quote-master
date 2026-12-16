// A local stand-in for Stripe, for the e2e tests only. Never deployed.
//
// - The app's server talks to it through the official Stripe SDK (it serves
//   the same /v1/checkout/sessions API shape the SDK uses).
// - Its /checkout/<id> page plays the part of Stripe's hosted checkout, with
//   Stripe's test card behavior: 4242… pays, 4000 0000 0000 9995 is declined
//   (insufficient funds), 4000 0025 0000 3155 needs an authentication step.
// - On success it sends checkout.session.completed to the app's webhook,
//   signed exactly the way Stripe signs (HMAC-SHA256 over "t.payload").
// - /__test/... lets tests re-deliver an event, deliver forged ones, etc.
import http from 'node:http'
import { createHmac, randomBytes } from 'node:crypto'

const PORT = Number(process.env.FAKE_STRIPE_PORT || 3457)
const APP = process.env.APP_URL || 'http://localhost:3456'
const SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_e2e_local'
const CONNECT_SECRET = process.env.STRIPE_CONNECT_WEBHOOK_SECRET || 'whsec_e2e_connect_local'

const sessions = new Map() // id -> session
const events = new Map() // id -> { event, payload }
const deliveries = [] // { eventId, status }
/** invoiceId -> ms to hold the webhook back (Stripe is sometimes slow). */
const delays = new Map()
// Stripe Connect: connected accounts, and every API call with its Stripe-Account header.
const accounts = new Map() // acct id -> account
const calls = [] // { method, path, account }
const id = (p) => `${p}_${randomBytes(12).toString('hex')}`

/** Stripe form encoding → flat map of "a[b][0][c]" keys. */
function parseForm(body) {
  const out = {}
  for (const [k, v] of new URLSearchParams(body)) out[k] = v
  return out
}

function sessionObject(s) {
  return { id: s.id, object: 'checkout.session', mode: 'payment', status: s.status, payment_status: s.payment_status, amount_total: s.amount, currency: 'usd', url: s.status === 'open' ? `http://localhost:${PORT}/checkout/${s.id}` : null, metadata: s.metadata, client_reference_id: s.client_reference_id, customer_email: s.customer_email ?? null, payment_intent: s.payment_intent, success_url: s.success_url, cancel_url: s.cancel_url, livemode: false }
}

function sign(payload, t = Math.floor(Date.now() / 1000), secret = SECRET) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`
}

async function deliver(eventId, { secret } = {}) {
  const e = events.get(eventId)
  // Direct charges are delivered to the Connect endpoint (their events carry `account`).
  const connect = Boolean(e.event.account)
  const res = await fetch(`${APP}/api/stripe/${connect ? 'connect/webhook' : 'webhook'}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(e.payload, undefined, secret ?? (connect ? CONNECT_SECRET : SECRET)) }, body: e.payload })
  const text = await res.text()
  deliveries.push({ eventId, status: res.status, body: text })
  return { status: res.status, body: text }
}

async function complete(s) {
  s.status = 'complete'
  s.payment_status = 'paid'
  s.payment_intent = id('pi')
  const event = { id: id('evt'), object: 'event', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000), livemode: false, api_version: '2025-01-01', ...(s.account ? { account: s.account } : {}), data: { object: sessionObject(s) } }
  const payload = JSON.stringify(event)
  events.set(event.id, { event, payload })
  s.eventId = event.id
  const wait = delays.get(s.metadata?.invoiceId)
  if (wait) { setTimeout(() => deliver(event.id).catch(() => {}), wait); return { status: 202, body: 'delayed' } }
  return deliver(event.id)
}

function accountObject(a) {
  return { id: a.id, object: 'account', type: a.type, charges_enabled: a.charges_enabled, payouts_enabled: a.payouts_enabled, details_submitted: a.details_submitted, livemode: false, metadata: a.metadata }
}
function v2Account(a) {
  return {
    id: a.id, object: 'v2.core.account', livemode: false,
    configuration: { merchant: { capabilities: {
      card_payments: { status: a.charges_enabled ? 'active' : 'pending' },
      stripe_balance: { payouts: { status: a.payouts_enabled ? 'active' : 'pending' } },
    } } },
    requirements: { entries: a.details_submitted ? [] : [{ awaiting_action_from: 'user' }] },
  }
}
function rememberAccount(idem, metadata) {
  const existing = idem && [...accounts.values()].find((a) => a.idem === idem)
  if (existing) return existing
  const a = { id: id('acct'), idem, type: 'standard', metadata, charges_enabled: false, payouts_enabled: false, details_submitted: false }
  accounts.set(a.id, a)
  return a
}

const page = (s, msg = '', auth = false) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pay · Stripe (test stand-in)</title>
<style>body{font-family:-apple-system,sans-serif;max-width:420px;margin:40px auto;padding:0 16px}input{width:100%;font-size:18px;padding:12px;margin:6px 0 12px;box-sizing:border-box}button{width:100%;font-size:18px;padding:14px;background:#635bff;color:#fff;border:0;border-radius:8px}.err{color:#df1b41}</style></head><body>
<h1>Pay $${(s.amount / 100).toFixed(2)}</h1>
${msg ? `<p class="err" role="alert">${msg}</p>` : ''}
${auth ? `<form method="post" action="/checkout/${s.id}/auth"><p>Your bank needs you to confirm this payment.</p><button name="ok" value="1">Complete authentication</button></form><form method="post" action="/checkout/${s.id}/auth"><button name="ok" value="0" style="background:#888;margin-top:8px">Fail authentication</button></form>`
  : `<form method="post" action="/checkout/${s.id}/pay"><label>Card number<input name="card" autocomplete="off" placeholder="1234 1234 1234 1234"></label><label>Expiry<input name="exp" placeholder="MM / YY"></label><label>CVC<input name="cvc" placeholder="CVC"></label><button>Pay</button></form>
<p><a href="${s.cancel_url}">Back</a></p>`}
</body></html>`

const read = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)) })
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
const html = (res, body) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body) }
const redirect = (res, to) => { res.writeHead(303, { Location: to }); res.end() }

http.createServer(async (req, res) => {
  let m
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const p = url.pathname
  try {
    if (p.startsWith('/v1/') || p.startsWith('/v2/')) calls.push({ method: req.method, path: p, account: req.headers['stripe-account'] || null })
    // ---- Accounts v2 (Connect onboarding). Same stored accounts as v1.
    if (req.method === 'POST' && p === '/v2/core/accounts') {
      if (!/^Bearer sk_test_/.test(req.headers.authorization || '')) return json(res, 401, { error: { type: 'authentication_error', message: 'Invalid API Key' } })
      const body = JSON.parse(await read(req) || '{}')
      const a = rememberAccount(req.headers['idempotency-key'], { orgId: body.metadata?.orgId })
      return json(res, 200, v2Account(a))
    }
    m = p.match(/^\/v2\/core\/accounts\/([^/]+)$/)
    if (m && req.method === 'GET') { const a = accounts.get(m[1]); return a ? json(res, 200, v2Account(a)) : json(res, 404, { error: { type: 'invalid_request_error', message: 'No such account' } }) }
    if (req.method === 'POST' && p === '/v2/core/account_links') {
      const body = JSON.parse(await read(req) || '{}')
      const account = body.account
      const returnUrl = body.use_case?.account_onboarding?.return_url || ''
      if (!accounts.has(account)) return json(res, 404, { error: { type: 'invalid_request_error', message: 'No such account' } })
      return json(res, 200, { object: 'v2.core.account_link', url: `http://localhost:${PORT}/onboarding/${account}?return=${encodeURIComponent(returnUrl)}` })
    }
    // ---- Stripe API (what the SDK calls)
    if (req.method === 'POST' && p === '/v1/accounts') {
      if (!/^Bearer sk_test_/.test(req.headers.authorization || '')) return json(res, 401, { error: { type: 'authentication_error', message: 'Invalid API Key' } })
      const f = parseForm(await read(req))
      const a = rememberAccount(req.headers['idempotency-key'], { orgId: f['metadata[orgId]'] })
      a.type = f.type
      return json(res, 200, accountObject(a))
    }
    m = p.match(/^\/v1\/accounts\/([^/]+)$/)
    if (m && req.method === 'GET') { const a = accounts.get(m[1]); return a ? json(res, 200, accountObject(a)) : json(res, 404, { error: { type: 'invalid_request_error', message: 'No such account' } }) }
    if (req.method === 'POST' && p === '/v1/account_links') {
      const f = parseForm(await read(req))
      if (!accounts.has(f.account)) return json(res, 404, { error: { type: 'invalid_request_error', message: 'No such account' } })
      return json(res, 200, { object: 'account_link', url: `http://localhost:${PORT}/onboarding/${f.account}?return=${encodeURIComponent(f.return_url)}`, expires_at: Math.floor(Date.now() / 1000) + 300 })
    }
    if (req.method === 'POST' && p === '/v1/checkout/sessions') {
      if (!/^Bearer sk_test_/.test(req.headers.authorization || '')) return json(res, 401, { error: { type: 'authentication_error', message: 'Invalid API Key' } })
      const f = parseForm(await read(req))
      const s = {
        id: id('cs_test'), status: 'open', payment_status: 'unpaid', payment_intent: null,
        amount: Number(f['line_items[0][price_data][unit_amount]']) * Number(f['line_items[0][quantity]'] || 1),
        metadata: Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v])),
        account: req.headers['stripe-account'] || null,
        client_reference_id: f.client_reference_id, customer_email: f.customer_email, success_url: f.success_url, cancel_url: f.cancel_url,
      }
      sessions.set(s.id, s)
      return json(res, 200, sessionObject(s))
    }
    m = p.match(/^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/)
    if (m) {
      const s = sessions.get(m[1])
      if (!s) return json(res, 404, { error: { type: 'invalid_request_error', message: 'No such checkout.session' } })
      if (m[2] && req.method === 'POST') { if (s.status === 'open') s.status = 'expired'; return json(res, 200, sessionObject(s)) }
      return json(res, 200, sessionObject(s))
    }

    // ---- Hosted checkout page
    m = p.match(/^\/checkout\/([^/]+)(\/pay|\/auth)?$/)
    if (m) {
      const s = sessions.get(m[1])
      if (!s) return html(res, '<h1>Not found</h1>')
      if (s.status !== 'open') return html(res, `<h1>This checkout session is ${s.status}.</h1>`)
      if (m[2] === '/pay') {
        const card = String(parseForm(await read(req)).card || '').replace(/\D/g, '')
        if (card === '4000000000009995') return html(res, page(s, 'Your card has insufficient funds. Try a different card.'))
        if (card === '4000002500003155') return html(res, page(s, '', true))
        if (card !== '4242424242424242') return html(res, page(s, 'Your card number is invalid.'))
        await complete(s)
        return redirect(res, s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id))
      }
      if (m[2] === '/auth') {
        if (parseForm(await read(req)).ok !== '1') return html(res, page(s, 'We are unable to authenticate your payment method. Please choose a different payment method and try again.'))
        await complete(s)
        return redirect(res, s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id))
      }
      return html(res, page(s))
    }

    // ---- Hosted onboarding page (stand-in for Stripe's account setup)
    m = p.match(/^\/onboarding\/([^/]+)$/)
    if (m) return html(res, `<!doctype html><title>Stripe setup (test stand-in)</title><h1>Set up payments</h1><p>${m[1]}</p><a href="${url.searchParams.get('return')}">Back to the app</a>`)

    // ---- Test controls
    if (p === '/__test/calls') return json(res, 200, calls)
    if (p === '/__test/reset-calls' && req.method === 'POST') { calls.length = 0; return json(res, 200, { ok: true }) }
    if (p === '/__test/accounts') return json(res, 200, [...accounts.values()].map(accountObject))
    // Make an account ready / incomplete, as if the owner finished (or didn't finish) Stripe's form.
    m = p.match(/^\/__test\/account\/([^/]+)$/)
    if (m && req.method === 'POST') {
      const a = accounts.get(m[1])
      if (!a) return json(res, 404, { error: 'no account' })
      Object.assign(a, { charges_enabled: url.searchParams.get('charges') === '1', payouts_enabled: url.searchParams.get('payouts') === '1', details_submitted: url.searchParams.get('details') === '1' })
      return json(res, 200, accountObject(a))
    }
    if (p === '/__test/sessions') return json(res, 200, [...sessions.values()].map(sessionObject).map((x, i) => ({ ...x, eventId: [...sessions.values()][i].eventId ?? null, account: [...sessions.values()][i].account ?? null })))
    if (p === '/__test/deliveries') return json(res, 200, deliveries)
    m = p.match(/^\/__test\/redeliver\/([^/]+)$/)
    if (m && req.method === 'POST') return json(res, 200, await deliver(m[1]))
    m = p.match(/^\/__test\/forge\/([^/]+)$/)
    if (m && req.method === 'POST') return json(res, 200, await deliver(m[1], { secret: 'whsec_wrong' }))
    // Pay a session as if in another tab, without going through the page.
    m = p.match(/^\/__test\/complete\/([^/]+)$/)
    if (m && req.method === 'POST') { const s = sessions.get(m[1]); return json(res, 200, s ? await complete(s) : { error: 'no session' }) }
    m = p.match(/^\/__test\/delay\/([^/]+)$/)
    if (m && req.method === 'POST') { delays.set(m[1], Number(url.searchParams.get('ms') || 0)); return json(res, 200, { ok: true }) }
    if (p === '/__health') return json(res, 200, { ok: true })
    json(res, 404, { error: { message: `fake stripe: no route ${req.method} ${p}` } })
  } catch (e) {
    json(res, 500, { error: { message: String(e) } })
  }
}).listen(PORT, () => console.log(`fake stripe on :${PORT}`))
