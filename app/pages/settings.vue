<script setup lang="ts">
import { serverBuild, type UpdateCheck } from '~/plugins/update.client'
import { closeStore } from '~/composables/useStore'
import { BRAND_SWATCHES, DEFAULT_BRAND } from '~/utils/brand'
import { WEEKDAY_NAMES, closedDaysOf } from '~/utils/jobs'
import { LOGO_TYPES, removeLogo, uploadLogo } from '~/utils/logo'

const { state, sync, exportAll, importAll, resetTemplates } = useStore()
const { session, can, signOut } = useSession()
const supabase = useSupabaseClient()
const router = useRouter()
const me = session.member!
const s = state.settings
const msg = ref('')

// ---------- your profile (name/phone/bio shown to customers later) ----------
const profile = reactive({ display_name: me.displayName, phone: '', bio: '' })
const profileMsg = ref('')
onMounted(async () => {
  const { data } = await supabase.from('members').select('display_name, phone, bio')
    .eq('org_id', me.orgId).eq('user_id', me.userId).maybeSingle()
  if (data) Object.assign(profile, data)
})
async function saveProfile() {
  profileMsg.value = 'Saving…'
  const { error } = await supabase.from('members').update({ ...profile } as never).eq('org_id', me.orgId).eq('user_id', me.userId)
  profileMsg.value = error ? (navigator.onLine ? error.message : "You're offline. Try again with signal.") : 'Saved.'
  if (!error) me.displayName = profile.display_name
}

// ---------- appearance (this device) and brand (whole company) ----------
const colorMode = useColorMode()
const APPEARANCE = [
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
  { value: 'system', label: 'Match device', icon: 'i-lucide-smartphone' },
] as const
const brandKey = computed(() => s.brand ?? DEFAULT_BRAND)
const logoBusy = ref(false)
const logoMsg = ref('')
async function pickLogo(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  logoBusy.value = true
  logoMsg.value = ''
  try {
    const old = s.logo
    s.logo = await uploadLogo(supabase, me.orgId, file)
    void removeLogo(supabase, old)
  } catch (err) {
    logoMsg.value = (err as Error).message
  } finally {
    logoBusy.value = false
  }
}
function clearLogo() {
  const old = s.logo
  s.logo = undefined
  void removeLogo(supabase, old)
}

// ---------- closed days (whole company) ----------
const closedDaysSel = computed(() => closedDaysOf(s))
function toggleClosedDay(d: number) {
  const cur = closedDaysOf(s)
  s.closedDays = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort((a, b) => a - b)
}

// ---------- sync ----------
const syncLabel = computed(() => {
  const st = sync.status
  if (st.state === 'syncing') return 'Syncing…'
  if (st.state === 'offline') return st.pending ? `Offline · ${st.pending} change${st.pending > 1 ? 's' : ''} will upload when you have signal` : 'Offline · everything is saved on this device'
  if (st.state === 'error') return `Sync problem: ${st.error}`
  if (st.pending) return `${st.pending} change${st.pending > 1 ? 's' : ''} uploading…`
  return st.lastSynced ? `All synced · ${new Date(st.lastSynced).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : 'Not synced yet'
})

// Next quote number lives on the company record (shared by every device).
const nextNumber = ref(s.nextNumber)
watch(() => s.nextNumber, (n) => { nextNumber.value = n })
async function saveNextNumber() {
  const n = Math.floor(Number(nextNumber.value))
  if (!n || n < 1) return
  try {
    await sync.setNextNumber(n)
    s.nextNumber = n
    msg.value = `Next new quote will be #${n} (or the next free number).`
  } catch (e) {
    msg.value = (e as Error).message
  }
}

// ---------- sign out ----------
async function doSignOut() {
  await sync.run()
  if (sync.status.pending && !confirm(`${sync.status.pending} change(s) haven't uploaded yet and will be lost if you sign out. Sign out anyway?`)) return
  closeStore(true)
  await signOut()
  router.replace('/login')
}

// ---------- updates ----------
const { $checkForUpdate, $applyUpdate } = useNuxtApp()
const buildId = useRuntimeConfig().public.appVersion
const updateMsg = ref('')
async function checkUpdate() {
  updateMsg.value = 'Checking…'
  const result = await ($checkForUpdate as (force?: boolean) => Promise<UpdateCheck>)(true)
  if (result === 'ready') { updateMsg.value = 'Updating…'; await ($applyUpdate as () => Promise<void>)() }
  else if (result === 'current') updateMsg.value = `You have the latest version. (Server: ${serverBuild.value})`
  else updateMsg.value = navigator.onLine ? 'Couldn’t reach the server to check. Try again in a moment.' : 'Offline. Try again with signal.'
}

// ---------- backup (owner/admin only) ----------
function download() {
  if (!can.manage) return
  const blob = new Blob([exportAll()], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `quote-master-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}
async function upload(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f || !can.manage) return
  if (!confirm('Add everything from this backup? Matching quotes and items are replaced with the backup copy; nothing is removed.')) return
  try {
    importAll(await f.text())
    msg.value = 'Backup restored. It will sync to your team.'
  } catch (err) {
    msg.value = (err as Error).message
  }
}
function reset() {
  if (!can.manage) return
  if (confirm('Reset templates and pricebook to the built-in TrueSafe defaults for the whole team? Your quotes are kept, but any items or templates you created are removed.')) {
    resetTemplates()
    msg.value = 'Templates and pricebook reset.'
  }
}
const roleName = { owner: 'Owner', admin: 'Admin', tech: 'Tech' }
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <h1 class="large-title">Settings</h1>

      <div class="section-title">Account</div>
      <div class="list">
        <div class="list-row">
          <span class="avatar">{{ (profile.display_name || me.email).slice(0, 1).toUpperCase() }}</span>
          <span class="grow">
            <strong>{{ profile.display_name || me.email }}</strong>
            <div class="sub">{{ me.email }} · {{ roleName[me.role] }} · {{ me.orgName }}</div>
          </span>
        </div>
        <NuxtLink to="/team" class="list-row">
          <span class="grow"><strong>Team</strong><div class="sub">{{ can.manage ? 'Add techs, change roles, remove access' : 'See who is on the team' }}</div></span>
          <span class="chev">›</span>
        </NuxtLink>
        <div class="list-row">
          <span class="dot" :class="sync.status.state" />
          <span class="grow"><strong>Sync</strong><div class="sub" style="white-space:normal">{{ syncLabel }}</div></span>
          <button class="btn sm" :disabled="sync.status.state === 'syncing'" @click="sync.run()">Sync now</button>
        </div>
      </div>

      <div class="section-title">Your profile · customers will see this</div>
      <div class="card pad" style="display:grid;gap:12px">
        <div class="grid2">
          <label class="field"><span>Your name</span><input v-model="profile.display_name" class="input" autocapitalize="words" placeholder="Andrew White"></label>
          <label class="field"><span>Mobile</span><input v-model="profile.phone" class="input" type="tel" inputmode="tel"></label>
        </div>
        <label class="field"><span>Short bio</span><textarea v-model="profile.bio" class="input" rows="2" placeholder="Owner, 10 years fixing garage doors in Garland…" /></label>
        <div class="row"><button class="btn" @click="saveProfile">Save profile</button><span class="muted" style="font-size:14px">{{ profileMsg }}</span></div>
      </div>

      <div class="section-title">Appearance · this device</div>
      <div class="card pad" style="display:grid;gap:10px">
        <div class="seg" role="group" aria-label="Appearance">
          <button v-for="a in APPEARANCE" :key="a.value" :class="{ on: colorMode.preference === a.value }" :aria-pressed="colorMode.preference === a.value" @click="colorMode.preference = a.value">
            <UIcon :name="a.icon" class="seg-ico" />{{ a.label }}
          </button>
        </div>
        <p class="muted" style="font-size:13px;margin:0">Light is easiest to read outside in the sun. Customer pages and Present always stay light.</p>
      </div>

      <p v-if="!can.manage" class="muted" style="margin:22px 4px 0;font-size:14px">Business settings below are managed by your owner or admin.</p>

      <fieldset :disabled="!can.manage" class="plain">
        <div class="section-title">Business · shown on every quote</div>
        <div class="card pad grid2">
          <label class="field"><span>Business name</span><input v-model="s.businessName" class="input"></label>
          <label class="field"><span>Prepared by</span><input v-model="s.preparedBy" class="input" placeholder="Your name"></label>
          <label class="field"><span>Phone · approvals are texted here</span><input v-model="s.phone" class="input" type="tel"></label>
          <label class="field"><span>Email</span><input v-model="s.email" class="input" type="email"></label>
          <label class="field"><span>Website</span><input v-model="s.website" class="input"></label>
          <label class="field"><span>License # (optional)</span><input v-model="s.license" class="input"></label>
        </div>

        <div class="section-title">Closed days · the whole team sees it</div>
        <div class="card pad" style="display:grid;gap:10px">
          <div class="pills" role="group" aria-label="Closed days">
            <button
              v-for="(name, d) in WEEKDAY_NAMES" :key="d" type="button"
              :class="{ on: closedDaysSel.includes(d) }" :aria-pressed="closedDaysSel.includes(d)"
              :aria-label="name" @click="toggleClosedDay(d)"
            >{{ name.slice(0, 3) }}</button>
          </div>
          <p class="muted" style="font-size:13px;margin:0">Scheduling a job on a closed day warns right away and asks again before saving.</p>
        </div>

        <div class="section-title">Brand color · the whole team sees it</div>
        <div class="card pad" style="display:grid;gap:10px">
          <div class="swatches" role="group" aria-label="Brand color">
            <button
              v-for="b in BRAND_SWATCHES" :key="b.key" type="button" class="swatch"
              :aria-pressed="brandKey === b.key" :data-brand="b.key" @click="s.brand = b.key"
            >
              <span class="sw-dot" :style="{ background: `var(--color-${b.scale}-${b.light})` }">
                <UIcon v-if="brandKey === b.key" name="i-lucide-check" class="size-5" />
              </span>
              <span>{{ b.label }}{{ b.key === 'navy' ? ' (default)' : '' }}</span>
            </button>
          </div>
          <p class="muted" style="font-size:13px;margin:0">Used for buttons, tabs and highlights. Every color here is checked to stay readable in light and dark mode.</p>
        </div>

        <template v-if="can.manage">
        <div class="section-title">Logo · on your quotes, invoices and customer pages</div>
        <div class="card pad logo-card">
          <div class="logo-box" :class="{ empty: !s.logo }">
            <img v-if="s.logo" :src="s.logo" alt="Company logo" data-testid="logo-preview">
            <UIcon v-else name="i-lucide-image" class="size-7" />
          </div>
          <div class="logo-actions">
            <label class="logo-pick">
              <UButton as="span" :loading="logoBusy" icon="i-lucide-upload" color="neutral" variant="outline">{{ s.logo ? 'Replace logo' : 'Upload logo' }}</UButton>
              <input type="file" :accept="LOGO_TYPES.join(',')" class="sr-only" aria-label="Upload logo" :disabled="logoBusy" @change="pickLogo">
            </label>
            <UButton v-if="s.logo" color="neutral" variant="ghost" icon="i-lucide-trash-2" @click="clearLogo">Remove</UButton>
            <p class="muted" style="font-size:13px;margin:0;flex-basis:100%">PNG, JPEG or WebP. A square or wide logo on a transparent or white background looks best.</p>
            <p v-if="logoMsg" class="err" role="alert" style="margin:0;flex-basis:100%">{{ logoMsg }}</p>
          </div>
        </div>
        </template>

        <div class="section-title">Trust · leave blank to hide</div>
        <div class="card pad grid2">
          <label class="field"><span>Google rating</span><input v-model="s.rating" class="input" inputmode="decimal" placeholder="5.0"></label>
          <label class="field"><span>Number of reviews</span><input v-model="s.reviewCount" class="input" inputmode="numeric" placeholder="87"></label>
        </div>

        <div class="section-title">Quote fine print</div>
        <div class="card pad" style="display:grid;gap:12px">
          <label class="field"><span>Terms</span><textarea v-model="s.terms" class="input" rows="3" /></label>
          <div class="grid2">
            <label class="field"><span>Quotes valid for (days)</span><input v-model.number="s.validDays" class="input" inputmode="numeric"></label>
            <label class="field">
              <span>Next quote number</span>
              <div class="row"><input v-model.number="nextNumber" class="input" inputmode="numeric"><button class="btn" :disabled="nextNumber === s.nextNumber" @click="saveNextNumber">Set</button></div>
            </label>
          </div>
        </div>

        <div class="section-title">Warranties</div>
        <div class="card pad" style="display:grid;gap:10px">
          <label class="toggle"><input v-model="s.warrantyTransferable" type="checkbox">Warranties can transfer to a new homeowner</label>
          <p class="muted" style="font-size:13px;margin:0">Off (the default): coverage ends with the customer who bought the work, and nothing in the app promises otherwise. On: the office can transfer a warranty record when a house sells.</p>
        </div>

        <div class="section-title">Presenting</div>
        <div class="card pad" style="display:grid;gap:10px">
          <div class="field">
            <span>Order the customer sees options in</span>
            <div class="seg">
              <button :class="{ on: s.presentOrder === 'high-low' }" @click="s.presentOrder = 'high-low'">Best first</button>
              <button :class="{ on: s.presentOrder === 'low-high' }" @click="s.presentOrder = 'low-high'">Good first</button>
              <button :class="{ on: s.presentOrder === 'as-built' }" @click="s.presentOrder = 'as-built'">As I arrange</button>
            </div>
          </div>
          <p class="muted" style="font-size:13px;margin:0">
            Best first is top-down presenting: start with the most complete option and work down, so every option after it feels like a step down rather than an upsell.
            "Present" on your device walks through one option at a time in this order, then shows them all side by side to choose.
          </p>
        </div>
      </fieldset>

      <template v-if="can.manage">
        <div class="section-title">On this device</div>
        <div class="card pad">
          <label class="toggle"><input v-model="s.showMargins" type="checkbox">Show my costs and gross margin</label>
          <p class="muted" style="font-size:13px;margin:4px 0 0">Costs are never shown to customers or included in shared links.</p>
        </div>
      </template>

      <div class="section-title">App version</div>
      <div class="card pad row" style="flex-wrap:wrap">
        <div style="flex:1;min-width:180px">
          <div class="tabular" style="font-weight:700">Build {{ buildId }}</div>
          <div class="muted" style="font-size:13px">{{ updateMsg || 'Updates also show as a banner at the top when you open the app.' }}</div>
        </div>
        <button class="btn" @click="checkUpdate">Check for updates</button>
      </div>

      <!-- Owner/admin only: a backup is the whole company's data, and restore overwrites. -->
      <template v-if="can.manage">
        <div class="section-title">Backup</div>
        <div class="card pad">
          <p class="muted" style="margin:0 0 14px;font-size:14px">
            Everything is saved to your team's account automatically. A backup file is an extra copy you keep yourself.
          </p>
          <div class="row" style="flex-wrap:wrap">
            <button class="btn" @click="download">Download backup</button>
            <label class="btn">Restore backup<input type="file" accept="application/json,.json" hidden @change="upload"></label>
            <span class="spacer" />
            <button class="btn danger" @click="reset">Reset pricebook</button>
          </div>
        </div>
      </template>
      <p v-if="msg" style="margin:12px 4px 0;font-weight:600">{{ msg }}</p>

      <button class="btn danger block" style="margin-top:28px" @click="doSignOut">Sign out</button>
    </div>
  </div>
</template>

<style scoped>
.logo-card { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
.logo-box { width: 88px; height: 88px; border-radius: var(--qm-radius-lg); border: 1px solid var(--line); background: #fff; display: grid; place-items: center; overflow: hidden; flex: 0 0 auto; }
.logo-box.empty { background: var(--bg); color: var(--ink-3); border-style: dashed; }
.logo-box img { max-width: 100%; max-height: 100%; object-fit: contain; padding: 8px; }
.logo-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; flex: 1; min-width: 220px; }
.logo-pick { cursor: pointer; }
.err { color: var(--color-error); font-weight: 600; font-size: 14px; }
.avatar { flex: 0 0 40px; height: 40px; border-radius: 50%; background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 700; }
.plain { border: 0; margin: 0; padding: 0; min-width: 0; }
.plain:disabled { opacity: .7; }
.dot { flex: 0 0 10px; height: 10px; border-radius: 50%; background: var(--green); }
.dot.syncing { background: var(--blue); animation: pulse 1s infinite; }
.dot.offline { background: var(--ink-3); }
.dot.error { background: var(--red); }
@keyframes pulse { 50% { opacity: .3; } }
.seg-ico { width: 18px; height: 18px; margin-right: 6px; vertical-align: -3px; }
.swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; }
.swatch { display: grid; justify-items: center; gap: 6px; padding: 8px 4px; min-height: 44px; border: 0; border-radius: var(--qm-radius-md); background: none; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); text-align: center; }
.swatch[aria-pressed="true"] { background: var(--bg); color: var(--ink); }
.sw-dot { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; color: #fff; box-shadow: 0 0 0 2px var(--color-outline); }
fieldset:disabled .swatch { cursor: default; }
</style>
