<script setup lang="ts">
// Quotes deleted in the last 30 days, from the database. Restoring one brings
// it back on every device at the next sync.
import type { Quote } from '~/utils/types'
import { money, optionTotal } from '~/utils/helpers'

const supabase = useSupabaseClient()
const { session } = useSession()
const { sync } = useStore()
const { show } = useAppToast()
const me = session.member!

interface Row { id: string, number: number, data: Quote, updated_at: string }
const rows = ref<Row[]>([])
const loading = ref(true)
const error = ref('')
const busy = ref('')

async function load() {
  loading.value = true
  // A quote deleted a moment ago may not have uploaded yet: send it first.
  if (navigator.onLine) await sync.run().catch(() => {})
  const since = new Date(Date.now() - 30 * 864e5).toISOString()
  const { data, error: e } = await supabase.from('quotes').select('id, number, data, updated_at')
    .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false })
  loading.value = false
  if (e) { error.value = navigator.onLine ? e.message : 'Connect to the internet to see deleted quotes.'; return }
  rows.value = (data ?? []) as Row[]
}
onMounted(load)

async function restore(r: Row) {
  busy.value = r.id
  const { error: e } = await supabase.from('quotes').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id)
  busy.value = ''
  if (e) { show(navigator.onLine ? e.message : "You're offline. Try again with signal."); return }
  rows.value = rows.value.filter((x) => x.id !== r.id)
  await sync.run()
  show(`Quote #${r.number} restored`)
}

const range = (q: Quote) => {
  const t = (q.options ?? []).map(optionTotal)
  if (!t.length) return ''
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
const daysLeft = (at: string) => Math.max(0, 30 - Math.floor((Date.now() - Date.parse(at)) / 864e5))
</script>

<template>
  <div>
    <header class="topbar">
      <div class="side"><NuxtLink to="/quotes" class="btn ghost sm" style="padding-left:4px">‹ Quotes</NuxtLink></div>
      <h1>Recently deleted</h1>
      <div class="side end" />
    </header>
    <div class="page">
      <p class="muted" style="margin:4px 4px 14px;font-size:14px">Deleted quotes stay here for 30 days. Older ones are kept in your records but no longer listed.</p>
      <p v-if="error" class="muted">{{ error }}</p>
      <div v-else-if="loading" class="muted" style="padding:20px 4px">Loading…</div>
      <div v-else-if="!rows.length" class="card empty"><h2>Nothing here</h2><p class="muted" style="margin:0">No quotes deleted in the last 30 days.</p></div>
      <div v-else class="list">
        <div v-for="r in rows" :key="r.id" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.customer?.name || 'No name' }}</strong>
            <div class="sub">#{{ r.number }} · {{ r.data.title }} · {{ range(r.data) }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="busy === r.id" @click="restore(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
