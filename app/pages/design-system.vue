<script setup lang="ts">
// Living style guide (docs/DESIGN-SYSTEM.md). Not in the navigation: open
// /design-system while signed in. Everything here is a real Nuxt UI component
// in our theme, so it's also what the offline-icon test checks.
import { BRAND_SWATCHES, DEFAULT_BRAND, type BrandKey } from '~/utils/brand'
import { INVOICE_STATUS, JOB_STATUS, QUOTE_STATUS } from '~/utils/status'

const { $setBrand } = useNuxtApp()
const setBrand = $setBrand as (key: BrandKey) => void
const brand = useState<BrandKey>('brand')
// A preview: leaving the page puts the company's color back.
const saved = brand.value
onBeforeUnmount(() => setBrand(saved ?? DEFAULT_BRAND))

const groups = [
  { title: 'Quotes', items: Object.values(QUOTE_STATUS) },
  { title: 'Jobs', items: Object.values(JOB_STATUS) },
  { title: 'Invoices', items: Object.values(INVOICE_STATUS) },
]
const name = ref('Jordan Example')
const breakdown = ref(true)
</script>

<template>
  <div class="ds font-sans">
    <header class="mb-6">
      <p class="text-sm text-muted">SquatchFlow</p>
      <h1 class="text-3xl font-bold tracking-tight text-highlighted">Design system</h1>
      <p class="mt-1 text-base text-toned">Nuxt UI components in our theme. See docs/DESIGN-SYSTEM.md.</p>
    </header>

    <section class="mb-8" aria-labelledby="brand-h">
      <h2 id="brand-h" class="mb-3 text-xl font-semibold text-highlighted">Brand color</h2>
      <div class="flex flex-wrap gap-3" role="group" aria-label="Brand color preview">
        <button
          v-for="s in BRAND_SWATCHES" :key="s.key" type="button"
          class="flex w-16 flex-col items-center gap-1 rounded-lg p-1 text-xs font-medium text-toned"
          :aria-pressed="brand === s.key" :data-brand="s.key" @click="setBrand(s.key)"
        >
          <span class="grid size-11 place-items-center rounded-full text-white" :style="{ background: `var(--color-${s.scale}-${s.light})` }">
            <UIcon v-if="brand === s.key" name="i-lucide-check" class="size-5" />
          </span>
          {{ s.label }}
        </button>
      </div>
      <p class="mt-2 text-sm text-muted">Preview only. Leaving this page puts the company color back.</p>
    </section>

    <div class="grid gap-6 lg:grid-cols-2">
      <section v-for="mode in ['light', 'dark']" :key="mode" :class="mode" class="rounded-2xl bg-default p-5 ring ring-default" :aria-label="`${mode} mode`">
        <h2 class="mb-4 text-lg font-semibold capitalize text-highlighted">{{ mode }}</h2>

        <div class="mb-5 flex flex-wrap items-center gap-2">
          <UButton size="xl" icon="i-lucide-pen-line">Present</UButton>
          <UButton size="xl" color="primary" variant="soft" icon="i-lucide-send">Send</UButton>
          <UButton size="xl" color="neutral" variant="outline" icon="i-lucide-phone">Call</UButton>
          <UButton size="xl" color="neutral" variant="ghost" icon="i-lucide-ellipsis" aria-label="More actions" />
        </div>

        <div v-for="g in groups" :key="g.title" class="mb-4">
          <h3 class="mb-2 text-sm font-semibold text-muted">{{ g.title }}</h3>
          <div class="flex flex-wrap gap-2">
            <UBadge v-for="st in g.items" :key="st.label" :color="st.color" variant="subtle" size="lg" :icon="st.icon">{{ st.label }}</UBadge>
          </div>
        </div>

        <UCard class="mt-5">
          <template #header>
            <div class="flex items-center justify-between">
              <span class="font-semibold text-highlighted">Customer</span>
              <UButton variant="link" icon="i-lucide-users">Choose saved</UButton>
            </div>
          </template>
          <div class="flex flex-col gap-4">
            <UFormField label="Name"><UInput v-model="name" size="xl" class="w-full" /></UFormField>
            <UFormField label="Mobile" help="Texts go to this number."><UInput size="xl" class="w-full" type="tel" placeholder="469-555-0100" icon="i-lucide-phone" /></UFormField>
            <USwitch v-model="breakdown" label="Let the customer see the price breakdown" />
          </div>
        </UCard>

        <div class="mt-5 flex items-baseline justify-between rounded-xl bg-elevated px-4 py-3">
          <span class="text-toned">Total</span>
          <span class="text-2xl font-bold tabular-nums text-highlighted">$1,149</span>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ds { max-width: 1100px; margin: 0 auto; padding: calc(var(--safe-top, 0px) + 24px) 16px 120px; }
</style>
