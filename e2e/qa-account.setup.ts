// One throwaway QA company, user and owner membership for the whole run, shared
// by every project and worker. The web server only accepts one QA_LOGIN_EMAIL
// (set from E2E_QA_EMAIL in playwright.config.ts), so the account is made here
// once and deleted when the run ends. The real /qa-login path is used.
import { createClient } from '@supabase/supabase-js'
import { billingTableRequired, isMissingBillingTable, missingBillingTableMessage } from './billingTable'

export default async function globalSetup() {
  const email = process.env.E2E_QA_EMAIL!
  if (!/^e2e-qa-.+@example\.com$/.test(email)) throw new Error('E2E_QA_EMAIL must look like e2e-qa-<id>@example.com')
  const runId = email.split('@')[0]!.replace('e2e-qa-', '')
  const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  await removeStale(admin)

  const { data: org, error: e1 } = await admin.from('organizations')
    .insert({ name: `E2E QA Sandbox ${runId}`, qa_sandbox: true }).select('id').single()
  if (e1) throw e1
  const { error: billingErr } = await admin.from('company_billing').upsert({ org_id: org.id, comped: true }, { onConflict: 'org_id' })
  if (billingErr && isMissingBillingTable(billingErr) && billingTableRequired()) throw new Error(missingBillingTableMessage())
  if (billingErr && !isMissingBillingTable(billingErr)) throw billingErr
  const { data: u, error: e2 } = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (e2) { await admin.from('organizations').delete().eq('id', org.id); throw e2 }
  const { error: e3 } = await admin.from('members').insert({ org_id: org.id, user_id: u.user.id, role: 'owner', email, active: true })
  if (e3) {
    await admin.from('organizations').delete().eq('id', org.id)
    await admin.auth.admin.deleteUser(u.user.id)
    throw e3
  }

  return async () => {
    await admin.from('organizations').delete().eq('id', org.id) // cascades to members
    await admin.auth.admin.deleteUser(u.user.id)
    // The technician that /qa-login?role=technician creates (owner email + "+tech").
    // Assumes QA_LOGIN_TECH_EMAIL is unset for e2e runs; an override would not be cleaned up here.
    const [local, domain] = email.split('@')
    const techEmail = `${local}+tech@${domain}`
    for (let page = 1; page < 20; page++) {
      const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 })
      const tech = data?.users.find((x) => x.email === techEmail)
      if (tech) { await admin.auth.admin.deleteUser(tech.id); break }
      if (!data || data.users.length < 200) break
    }
  }
}

// Leftovers from runs that crashed: only E2E QA companies and e2e-qa-*@example.com
// users more than 3 hours old. The real QA Sandbox company is never matched.
async function removeStale(admin: ReturnType<typeof createClient>) {
  const cutoff = Date.now() - 3 * 3600_000
  try {
    const { data: orgs } = await admin.from('organizations').select('id').like('name', 'E2E QA Sandbox %').lt('created_at', new Date(cutoff).toISOString())
    for (const o of orgs ?? []) await admin.from('organizations').delete().eq('id', o.id)
    const perPage = 1000
    for (let page = 1; ; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage })
      if (error) break
      for (const u of data.users) {
        if (u.email?.startsWith('e2e-qa-') && u.email.endsWith('@example.com') && new Date(u.created_at).getTime() < cutoff) await admin.auth.admin.deleteUser(u.id)
      }
      if (data.users.length < perPage) break
    }
  } catch { /* cleanup is best effort */ }
}
