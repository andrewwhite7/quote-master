// Print a direct database URL built from the Vercel/Supabase env, but only
// after proving the host really is this project. POSTGRES_URL_NON_POOLING is
// not reliable across environments: in this Vercel setup Development's copy
// has pointed at the production database. The direct host always carries the
// project ref.
const ref = process.env.SUPABASE_PROJECT_REF
const host = process.env.POSTGRES_HOST
if (!ref || !host) throw new Error('Missing SUPABASE_PROJECT_REF or POSTGRES_HOST')
if (host !== `db.${ref}.supabase.co`) {
  throw new Error(`Refusing to connect: POSTGRES_HOST (${host}) is not db.${ref}.supabase.co`)
}
const user = process.env.POSTGRES_USER || 'postgres'
const password = process.env.POSTGRES_PASSWORD
const db = process.env.POSTGRES_DATABASE || 'postgres'
if (!password) throw new Error('Missing POSTGRES_PASSWORD')
process.stdout.write(`postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:5432/${db}?sslmode=require`)
