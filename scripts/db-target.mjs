// Guard: the env file really is for the project we mean to change.
const want = process.argv[2]
const got = process.env.SUPABASE_PROJECT_REF
if (!want || got !== want) {
  console.error(`Wrong database: SUPABASE_PROJECT_REF is ${got}, expected ${want}. Nothing was run.`)
  process.exit(1)
}
console.log(`Target: ${process.env.POSTGRES_HOST} (${got})`)
