// One-time (re-runnable) setup of the QA test company and its owner account.
//
//   node --env-file=.env scripts/qa-setup.mjs [qa-email]
//
// Creates, if missing:
//   - company "QA Sandbox (test data)", flagged qa_sandbox, so it's walled off
//     from the real True Safe company (separate data, row level security)
//   - the QA user (no password; signs in through /qa-login only), owner there
// Refuses to continue if the QA email is on any other company.
import { createClient } from '@supabase/supabase-js'

const email = (process.argv[2] || process.env.QA_LOGIN_EMAIL || 'truesafegaragedoors+qa@gmail.com').trim().toLowerCase()
const ORG_NAME = 'QA Sandbox (test data)'
const a = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })

// 1. Company
let { data: org } = await a.from('organizations').select('id, name, qa_sandbox').eq('qa_sandbox', true).eq('name', ORG_NAME).maybeSingle()
if (!org) {
  const r = await a.from('organizations').insert({
    name: ORG_NAME, qa_sandbox: true, next_quote_number: 9001, next_invoice_number: 9001,
    settings: { businessName: 'QA Sandbox (test)', phone: '469-555-0100', email: '', website: '', terms: 'Test company. Nothing here is real.' },
  }).select('id, name, qa_sandbox').single()
  if (r.error) throw r.error
  org = r.data
  console.log('created company', org.id)
} else console.log('company exists', org.id)

// 2. User (no password; email confirmed so a sign-in token works)
let user = null
for (let page = 1; !user && page < 20; page++) {
  const { data } = await a.auth.admin.listUsers({ page, perPage: 200 })
  user = data.users.find((u) => u.email?.toLowerCase() === email) ?? null
  if (data.users.length < 200) break
}
if (!user) {
  const r = await a.auth.admin.createUser({ email, email_confirm: true, app_metadata: { qa: true } })
  if (r.error) throw r.error
  user = r.data.user
  console.log('created user', email)
} else console.log('user exists', email)

// 3. Safety: the QA account must not be on any real company.
const { data: ms } = await a.from('members').select('org_id').eq('user_id', user.id)
const other = (ms ?? []).filter((m) => m.org_id !== org.id)
if (other.length) throw new Error(`${email} is on ${other.length} other company(ies). Use a different QA email.`)

// 4. Owner membership
const { error } = await a.from('members').upsert({ org_id: org.id, user_id: user.id, role: 'owner', email, display_name: 'QA Tester', active: true }, { onConflict: 'org_id,user_id' })
if (error) throw error
console.log(`ready: ${email} is owner of "${ORG_NAME}" (${org.id})`)
