<script setup lang="ts">
// The customer's link: https://<app>/s/<token>. No account needed. Loads the
// quote you sent from the server, records that it was viewed, and saves the
// approval + signature straight back to your quote.
import type { SharedQuote } from '~/utils/types'
import { applyBrand } from '~/utils/brand'
import type { ApprovePayload } from '~/components/QuoteDocument.vue'
import type { DepositFact } from '~/utils/estimatePresent'
import type { PublicHandoff } from '~/utils/customerHandoff'

definePageMeta({ layout: false, colorMode: 'system' })

interface Approved { optionId: string, signedName: string, at: string, total: number, addOnIds?: string[] }

const route = useRoute()
const token = String(route.params.token)
const quote = ref<SharedQuote | null>(null)
const hash = ref('')
const approved = ref<Approved | null>(null)
const deposit = ref<DepositFact | null>(null)
const handoff = ref<PublicHandoff | null>(null)
const failed = ref('')
const busy = ref(false)
const error = ref('')
const expired = ref(false)
const declined = ref(false)
const superseded = ref(false)

async function loadQuote() {
  // Opening your own link while signed in (to check it) doesn't count as a view.
  const { data: { session } } = await useSupabaseClient().auth.getSession()
  const headers = session ? { Authorization: `Bearer ${session.access_token}` } : undefined
  const r = await $fetch<{ quote: SharedQuote, hash: string, approved: Approved | null, deposit: DepositFact | null, handoff: PublicHandoff | null, declined: boolean, superseded: boolean, expiresAt: string, expired: boolean }>(`/api/public/q/${encodeURIComponent(token)}`, { headers })
  quote.value = r.quote
  deposit.value = r.deposit ?? null
  handoff.value = r.handoff ?? null
  applyBrand(r.quote.b.brand)
  hash.value = r.hash
  approved.value = r.approved
  declined.value = r.declined
  superseded.value = r.superseded
  expired.value = r.expired
  useHead({ title: `Quote #${r.quote.n} · ${r.quote.b.businessName}` })
}

onMounted(async () => {
  try {
    await loadQuote()
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    failed.value = status === 410 ? 'This quote is no longer available.' : status === 404 ? 'We couldn’t find this quote. Check the link, or ask for it to be sent again.' : 'This quote didn’t load. Check your connection and try again.'
  }
})

async function approve(p: ApprovePayload) {
  busy.value = true
  error.value = ''
  try {
    const r = await $fetch<{ approved: Approved }>(`/api/public/q/${encodeURIComponent(token)}/approve`, {
      method: 'POST',
      body: { optionId: p.optionId, addOnIds: p.addOnIds, signedName: p.signedName, signature: p.signature, consent: true, hash: hash.value },
    })
    approved.value = r.approved
    await loadQuote().catch(() => {})
    window.scrollTo({ top: 0, behavior: 'smooth' })
  } catch (e) {
    const err = e as { data?: { statusMessage?: string }, statusMessage?: string }
    error.value = err.data?.statusMessage || (navigator.onLine ? 'Something went wrong. Please try again.' : 'You’re offline. Connect and try again.')
  } finally {
    busy.value = false
  }
}
async function declineQuote() {
  busy.value = true
  error.value = ''
  try {
    await $fetch(`/api/public/q/${encodeURIComponent(token)}/decline`, { method: 'POST', body: { hash: hash.value } })
    declined.value = true
    window.scrollTo({ top: 0, behavior: 'smooth' })
  } catch (e) {
    const err = e as { data?: { statusMessage?: string }, statusMessage?: string }
    error.value = err.data?.statusMessage || (navigator.onLine ? 'Could not decline this quote. Please try again.' : 'You’re offline. Connect and try again.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <QuoteDocument v-if="quote" :quote="quote" mode="link" :approved="approved" :declined="declined" :superseded="superseded" :expired="expired" :busy="busy" :error="error" :deposit="deposit" :handoff="handoff" @approve="approve" @decline="declineQuote" />
  <div v-else-if="failed" class="page empty" style="padding-top:80px">
    <h2>{{ failed }}</h2>
  </div>
  <div v-else class="page empty" style="padding-top:30vh"><p class="muted">Loading your quote…</p></div>
</template>
