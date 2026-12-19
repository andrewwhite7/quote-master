<script setup lang="ts">
// Customer opens this from a texted link. The quote is decoded from the URL
// hash; nothing is fetched. Approving opens a pre-filled text back to you.
import type { SharedQuote } from '~/utils/types'
import { decodeQuote } from '~/utils/share'
import { applyBrand } from '~/utils/brand'
import { money } from '~/utils/helpers'
import { textUrl } from '~/utils/phone'

definePageMeta({ layout: false, colorMode: 'system' })

const quote = ref<SharedQuote | null>(null)
const error = ref(false)
const approved = ref<{ optionId: string, signedName: string, at: string, total: number, addOnIds?: string[] } | null>(null)
const key = computed(() => quote.value && `qm.view.approved.${quote.value.n}.${quote.value.d}`)

onMounted(async () => {
  try {
    quote.value = await decodeQuote(location.hash.slice(1))
    applyBrand(quote.value.b.brand)
    const saved = localStorage.getItem(key.value!)
    if (saved) approved.value = JSON.parse(saved)
    useHead({ title: `Quote #${quote.value.n} · ${quote.value.b.businessName}` })
  } catch {
    error.value = true
  }
})

function approve(p: { optionId: string, addOnIds: string[], total: number, signedName: string }) {
  const q = quote.value!
  const opt = q.o.find((o) => o.id === p.optionId)!
  const extras = q.a.filter((a) => p.addOnIds.includes(a.id)).map((a) => a.name)
  const body = [
    `I approve Quote #${q.n}: ${opt.tier} - ${opt.name}${extras.length ? ' + ' + extras.join(', ') : ''}.`,
    `Total ${money(p.total)}.`,
    `- ${p.signedName}${q.c.address ? ', ' + q.c.address : ''}`,
  ].join(' ')
  approved.value = { optionId: p.optionId, addOnIds: p.addOnIds, signedName: p.signedName, total: p.total, at: new Date().toISOString() }
  localStorage.setItem(key.value!, JSON.stringify(approved.value))
  const sms = textUrl(q.b.phone)
  if (sms) location.href = `${sms}?&body=${encodeURIComponent(body)}`
}
</script>

<template>
  <QuoteDocument v-if="quote" :quote="quote" mode="link" :approved="approved" @approve="approve" />
  <div v-else-if="error" class="page" style="text-align:center;padding-top:80px">
    <h2>This quote link didn't open</h2>
    <p class="muted">It may have been cut off when it was copied. Ask for the link to be sent again.</p>
  </div>
</template>
