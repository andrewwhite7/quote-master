<script setup lang="ts">
// Needs follow-up (#436). Nothing here sends on its own. Email goes through
// the same quote-email route as Send on the quote, and only after confirm.
import type { Quote } from '~/utils/types'
import { callUrl } from '~/utils/phone'
import {
  SNOOZE_CHOICES,
  applyFollowUp,
  followUpWhenLabel,
  listFollowUps,
  quoteFollowUpEnabled,
  recordFollowUpEmail,
  snoozeChoiceLabel,
} from '~/utils/quoteFollowUp'
import { toShared } from '~/utils/share'

const { state, sync } = useStore()
const { can, session } = useSession()
const api = useApi()
const toast = useAppToast()
const router = useRouter()
const route = useRoute()
const supabase = useSupabaseClient()

const enabled = computed(() => quoteFollowUpEnabled(state.settings))
const now = ref(Date.now())
const groups = computed(() => listFollowUps<Quote>(
  state.quotes,
  (q) => state.activity[q.id],
  now.value,
  {
    orgId: session.member?.orgId ?? '',
    role: session.member?.role ?? '',
    userId: session.member?.userId ?? '',
    companyQuotes: true,
  },
  enabled.value,
))
const total = computed(() => groups.value.opened.length + groups.value.never.length)
const sections = computed(() => [
  {
    id: 'opened' as const,
    title: 'Opened, no answer',
    detail: 'They opened the quote and haven’t approved or declined.',
    rows: groups.value.opened,
  },
  {
    id: 'never' as const,
    title: 'Never opened',
    detail: 'The link hasn’t been opened. A call or another email may help.',
    rows: groups.value.never,
  },
])

function showAll() {
  void router.replace({ query: { ...route.query, followUp: undefined } })
}

const sheet = ref<null | 'email' | 'snooze' | 'lost'>(null)
const pending = ref<Quote | null>(null)
const emailing = ref(false)
const emailErr = ref('')

function openSheet(kind: 'email' | 'snooze' | 'lost', q: Quote) {
  pending.value = q
  emailErr.value = ''
  sheet.value = kind
}
function closeSheet() {
  if (emailing.value) return
  sheet.value = null
  pending.value = null
}

function mark(q: Quote, action: 'followed' | 'snooze' | 'lost', days?: number) {
  if (!applyFollowUp(q, action, Date.now(), days)) return
  now.value = Date.now()
  void sync.run()
  const said = action === 'followed' ? 'Marked followed up' : action === 'lost' ? 'Marked lost' : `Snoozed for ${days} days`
  toast.show(said)
  closeSheet()
}

function tel(q: Quote) {
  return callUrl(q.customer?.phone || '')
}

async function copyLink(q: Quote) {
  const orgId = session.member?.orgId
  if (!orgId) return
  const { data, error } = await supabase.from('quote_links').select('token').eq('org_id', orgId).eq('quote_id', q.id).maybeSingle()
  const token = (data as { token?: string } | null)?.token
  if (error || !token) {
    toast.show('No customer link yet. Open the quote and send it first.')
    return
  }
  try {
    await navigator.clipboard.writeText(`${location.origin}/s/${token}`)
    toast.show('Link copied')
  } catch {
    toast.show('Couldn’t copy. Open the quote and copy the link there.')
  }
}

async function sendFollowUp() {
  const q = pending.value
  const orgId = session.member?.orgId
  const to = q?.customer.email?.trim()
  if (!q || !orgId || !to || emailing.value) return
  emailing.value = true
  emailErr.value = ''
  try {
    await api('/api/quotes/email', 'POST', {
      orgId, quoteId: q.id, snapshot: toShared(q, state.settings), to: [to],
    })
    recordFollowUpEmail(q, Date.now())
    now.value = Date.now()
    void sync.run()
    sheet.value = null
    pending.value = null
    toast.show(`Follow-up emailed to ${to}`)
  } catch (e) {
    emailErr.value = (e as Error).message || 'Could not send'
  } finally {
    emailing.value = false
  }
}
</script>

<template>
  <div data-testid="needs-follow-up">
    <div class="bar">
      <h2>Needs follow-up</h2>
      <button type="button" class="btn" @click="showAll">All quotes</button>
    </div>

    <div v-if="!enabled" class="empty" data-testid="follow-up-off">
      <p>Quote follow-ups are turned off.</p>
      <NuxtLink v-if="can.manage" to="/settings" class="btn">Turn on in Settings</NuxtLink>
    </div>
    <div v-else-if="!total" class="empty" data-testid="follow-up-empty">
      <p>No quotes need a follow-up.</p>
      <p class="muted">Sent quotes show up here after 2 days with no approval and no decline.</p>
    </div>

    <section v-for="section in enabled && total ? sections : []" :key="section.id" class="group" :data-testid="`follow-up-${section.id}`">
      <h3>{{ section.title }}</h3>
      <p class="muted">{{ section.detail }}</p>
      <p v-if="!section.rows.length" class="none">None right now.</p>
      <article v-for="q in section.rows" :key="q.id" class="frow" data-testid="follow-up-row">
        <NuxtLink :to="`/q/${q.id}`" class="who">
          <strong>{{ q.customer.name || 'No name yet' }}</strong>
          <span class="sub">#{{ q.number }} · {{ followUpWhenLabel(q, now) }}</span>
        </NuxtLink>
        <div class="acts">
          <a v-if="tel(q)" class="btn" :href="tel(q)" :aria-label="`Call ${q.customer.name || 'customer'}`">Call</a>
          <button v-else type="button" class="btn" disabled>Call</button>
          <button type="button" class="btn" @click="copyLink(q)">Copy link</button>
          <button type="button" class="btn primary" :disabled="!q.customer.email" @click="openSheet('email', q)">Send follow-up email</button>
        </div>
        <div class="acts">
          <button type="button" class="btn" @click="mark(q, 'followed')">Mark followed up</button>
          <button type="button" class="btn" @click="openSheet('snooze', q)">Snooze</button>
          <button type="button" class="btn danger" @click="openSheet('lost', q)">Mark lost</button>
        </div>
      </article>
    </section>

    <div v-if="sheet === 'email' && pending" class="sheet-backdrop" @click.self="closeSheet">
      <div class="sheet" role="dialog" aria-labelledby="follow-email-h" data-testid="follow-up-email-preview">
        <div class="grab" />
        <h2 id="follow-email-h">Send a follow-up email?</h2>
        <p><strong>{{ pending.customer.name || 'This customer' }}</strong> · quote #{{ pending.number }}</p>
        <p>To {{ pending.customer.email }}</p>
        <p class="muted">This uses the same quote email, with the link to approve. Nothing sends until you tap Send follow-up.</p>
        <p v-if="emailErr" class="err" role="alert">{{ emailErr }}</p>
        <button type="button" class="btn primary block" data-testid="follow-up-email-send" :disabled="emailing" @click="sendFollowUp">{{ emailing ? 'Sending…' : 'Send follow-up' }}</button>
        <button type="button" class="btn block" @click="closeSheet">Cancel</button>
      </div>
    </div>

    <div v-if="sheet === 'snooze' && pending" class="sheet-backdrop" @click.self="closeSheet">
      <div class="sheet" role="dialog" aria-labelledby="follow-snooze-h" data-testid="follow-up-snooze">
        <div class="grab" />
        <h2 id="follow-snooze-h">Snooze quote #{{ pending.number }}?</h2>
        <p class="muted">It leaves this list until then. Nothing is emailed.</p>
        <button v-for="days in SNOOZE_CHOICES" :key="days" type="button" class="btn block" @click="mark(pending, 'snooze', days)">{{ snoozeChoiceLabel(days) }}</button>
        <button type="button" class="btn block" @click="closeSheet">Cancel</button>
      </div>
    </div>

    <div v-if="sheet === 'lost' && pending" class="sheet-backdrop" @click.self="closeSheet">
      <div class="sheet" role="dialog" aria-labelledby="follow-lost-h" data-testid="follow-up-lost">
        <div class="grab" />
        <h2 id="follow-lost-h">Mark quote #{{ pending.number }} lost?</h2>
        <p>It leaves the follow-up list. The quote stays sent, and nothing is emailed.</p>
        <button type="button" class="btn danger block" data-testid="follow-up-lost-confirm" @click="mark(pending, 'lost')">Yes, mark lost</button>
        <button type="button" class="btn block" @click="closeSheet">Cancel</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bar { display: flex; align-items: center; gap: 12px; margin: 0 0 14px; }
.bar h2 { flex: 1; margin: 0; font-size: var(--qm-text-xl); }
.group { margin-top: 8px; }
.group h3 { margin: 16px 0 2px; font-size: var(--qm-text-lg); }
.muted { color: var(--ink-3); margin: 0 0 10px; }
.none, .empty p { margin: 0 0 8px; }
.empty { padding: 8px 0 16px; }
.frow { display: grid; gap: 8px; padding: 12px 0; border-top: 1px solid var(--line-2); }
.who { display: grid; align-content: center; min-height: 44px; text-decoration: none; color: inherit; }
.who strong { display: block; }
.sub { color: var(--ink-3); font-size: var(--qm-text-sm); }
.acts { display: flex; flex-wrap: wrap; gap: 8px; }
.acts .btn { white-space: normal; text-align: center; }
.sheet .btn.block { margin-top: 8px; }
.err { color: var(--color-error); margin: 8px 0; }
</style>
