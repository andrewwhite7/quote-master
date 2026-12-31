<script setup lang="ts">
// Due for a tune-up (#438). Owner and admin only. Nothing sends until Send.
import { callUrl } from '~/utils/phone'
import {
  techTuneUpRedirect,
  tuneUpEmailDraft,
  tuneUpReasonLabel,
  type TuneUpRow,
  type TuneUpStatus,
} from '~/utils/tuneUp'

const { can, session } = useSession()
const { state } = useStore()
const { copy, trade } = useTrade()
const api = useApi()
const toast = useAppToast()
const router = useRouter()

watch(() => session.member?.role, (role) => {
  if (techTuneUpRedirect('/tune-up', role)) void router.replace('/')
}, { immediate: true })

interface TuneUpList {
  enabled: boolean
  intervalMonths: number
  rows: TuneUpRow[]
  marksReady: boolean
}

const loading = ref(false)
const loadError = ref('')
const list = ref<TuneUpList | null>(null)
const sheet = ref<TuneUpRow | null>(null)
const emailing = ref(false)
const emailErr = ref('')
const marking = ref('')

const draft = computed(() => sheet.value
  ? tuneUpEmailDraft(sheet.value, { business: state.settings.businessName, phone: state.settings.phone, trade: trade.value })
  : null)

async function load() {
  const member = session.member
  if (!member || !can.manage) return
  loading.value = true
  loadError.value = ''
  try {
    list.value = await api<TuneUpList>(`/api/tune-up/list?orgId=${encodeURIComponent(member.orgId)}`, 'GET')
  } catch (e) {
    loadError.value = (e as Error).message || 'Could not load the tune-up list'
    list.value = null
  } finally {
    loading.value = false
  }
}

onMounted(() => { void load() })
watch(() => session.member?.orgId, () => { void load() })

function tel(row: TuneUpRow) {
  return callUrl(row.phone)
}

function openEmail(row: TuneUpRow) {
  sheet.value = row
  emailErr.value = ''
}

function closeSheet() {
  if (emailing.value) return
  sheet.value = null
}

async function sendReminder() {
  const row = sheet.value
  const orgId = session.member?.orgId
  if (!row || !orgId || emailing.value) return
  emailing.value = true
  emailErr.value = ''
  try {
    await api('/api/tune-up/email', 'POST', { orgId, rowId: row.id })
    sheet.value = null
    toast.show(`Tune-up reminder emailed to ${row.email}`)
  } catch (e) {
    emailErr.value = (e as Error).message || 'Could not send'
  } finally {
    emailing.value = false
  }
}

async function mark(row: TuneUpRow, status: TuneUpStatus) {
  const orgId = session.member?.orgId
  if (!orgId || marking.value) return
  marking.value = row.id
  try {
    await api('/api/tune-up/mark', 'POST', { orgId, rowId: row.id, status, cycleKey: row.cycleKey })
    if (list.value) list.value = { ...list.value, rows: list.value.rows.filter((item) => item.id !== row.id) }
    const said = status === 'contacted' ? 'Marked contacted' : status === 'booked' ? 'Marked booked' : 'Skipped'
    toast.show(said)
  } catch (e) {
    toast.show((e as Error).message || 'Could not save that mark')
  } finally {
    marking.value = ''
  }
}
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <h1 class="large-title">{{ copy.visitList }}</h1>
      <p class="muted">Past customers due for a visit, or whose warranty ends soon. You send each reminder yourself. Nothing goes out on its own.</p>

      <p v-if="loading" class="muted" data-testid="tune-up-loading">Loading…</p>
      <p v-else-if="loadError" class="err" role="alert" data-testid="tune-up-error">{{ loadError }}</p>

      <div v-else-if="list && !list.enabled" class="empty" data-testid="tune-up-off">
        <p>{{ copy.visitOff }}</p>
        <NuxtLink to="/settings" class="btn">Turn on in Settings</NuxtLink>
      </div>
      <div v-else-if="list && !list.rows.length" class="empty" data-testid="tune-up-empty">
        <p>{{ copy.visitEmpty }}</p>
        <p class="muted">A row shows up about a month before the {{ list.intervalMonths }}-month interval, or when a warranty ends within 30 days.</p>
      </div>

      <p v-if="list && list.enabled && !list.marksReady" class="muted" data-testid="tune-up-marks-pending">
        Marks need a database update before contacted, booked, or skip can be saved.
      </p>

      <article v-for="row in list?.enabled ? list.rows : []" :key="row.id" class="trow" data-testid="tune-up-row">
        <div class="who">
          <strong>{{ row.name }}</strong>
          <span class="sub">{{ row.address || 'No address' }}</span>
          <span class="sub">{{ row.lastJobLabel }} · {{ row.lastJobDate }}</span>
          <span v-if="row.workDone" class="sub">{{ row.workDone }}</span>
          <span class="sub">{{ tuneUpReasonLabel(row) }}</span>
        </div>
        <div class="acts">
          <a v-if="tel(row)" class="btn" :href="tel(row)" :aria-label="`Call ${row.name}`">Call</a>
          <button v-else type="button" class="btn" disabled>Call</button>
          <button type="button" class="btn primary" :disabled="!row.email" @click="openEmail(row)">{{ copy.visitReminder }}</button>
        </div>
        <div class="acts">
          <button type="button" class="btn" :disabled="!!marking || list?.marksReady === false" @click="mark(row, 'contacted')">Contacted</button>
          <button type="button" class="btn" :disabled="!!marking || list?.marksReady === false" @click="mark(row, 'booked')">Booked</button>
          <button type="button" class="btn" :disabled="!!marking || list?.marksReady === false" @click="mark(row, 'skip')">Skip</button>
        </div>
      </article>
    </div>

    <div v-if="sheet && draft" class="sheet-backdrop" @click.self="closeSheet">
      <div class="sheet" role="dialog" aria-labelledby="tune-email-h" data-testid="tune-up-email-preview">
        <div class="grab" />
        <h2 id="tune-email-h">{{ copy.visitEmailTitle }}</h2>
        <p><strong>{{ sheet.name }}</strong></p>
        <p>To {{ sheet.email }}</p>
        <p class="muted">{{ draft.subject }}</p>
        <p class="preview">{{ draft.text }}</p>
        <p class="muted">Nothing sends until you tap Send reminder.</p>
        <p v-if="emailErr" class="err" role="alert">{{ emailErr }}</p>
        <button type="button" class="btn primary block" data-testid="tune-up-email-send" :disabled="emailing" @click="sendReminder">{{ emailing ? 'Sending…' : 'Send reminder' }}</button>
        <button type="button" class="btn block" @click="closeSheet">Cancel</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.muted { color: var(--ink-3); margin: 0 0 12px; }
.empty { padding: 8px 0 16px; }
.empty p { margin: 0 0 8px; }
.trow { display: grid; gap: 8px; padding: 12px 0; border-top: 1px solid var(--line-2); }
.who { display: grid; gap: 2px; min-height: 44px; }
.sub { color: var(--ink-3); font-size: var(--qm-text-sm); }
.acts { display: flex; flex-wrap: wrap; gap: 8px; }
.acts .btn, .empty .btn { min-height: 44px; white-space: normal; text-align: center; }
.preview { white-space: pre-line; margin: 8px 0; }
.sheet .btn.block { margin-top: 8px; min-height: 44px; }
.err { color: var(--color-error); margin: 8px 0; }
</style>
