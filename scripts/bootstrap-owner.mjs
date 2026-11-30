// Creates the company and its first owner. Safe to run more than once.
//
//   node --env-file=.env scripts/bootstrap-owner.mjs "<company name>" <owner email>
//
// Public sign-ups are off, so the first person has to be created here; after
// that the owner invites everyone else from the Team screen.
import { createClient } from '@supabase/supabase-js'

const [name, email] = process.argv.slice(2)
if (!name || !email) {
  console.error('Usage: node --env-file=.env scripts/bootstrap-owner.mjs "<company name>" <owner email>')
  process.exit(1)
}

const url = process.env.SUPABASE_URL
const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !secret) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set (run `npx vercel env pull .env`)')

const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } })

async function findUser(addr) {
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw error
    const hit = data.users.find((u) => u.email?.toLowerCase() === addr.toLowerCase())
    if (hit || data.users.length < 200) return hit
  }
}

let user = await findUser(email)
if (!user) {
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (error) throw error
  user = data.user
  console.log('Created user', email)
} else {
  console.log('User already exists', email)
}

const { data: existing, error: memErr } = await admin.from('members').select('org_id, role').eq('user_id', user.id).eq('role', 'owner')
if (memErr) throw memErr
if (existing.length) {
  console.log('Already the owner of company', existing[0].org_id)
  process.exit(0)
}

const { data: org, error: orgErr } = await admin.from('organizations').insert({ name }).select().single()
if (orgErr) throw orgErr
const { error: insErr } = await admin.from('members').insert({
  org_id: org.id, user_id: user.id, role: 'owner', email, display_name: '',
})
if (insErr) throw insErr
console.log('Created company', org.id, 'with owner', email)
