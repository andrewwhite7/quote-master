<script setup lang="ts">
import type { Role } from '~/composables/useSession'

const supabase = useSupabaseClient()
const { session, can } = useSession()
const api = useApi()
const me = session.member!

interface Row { user_id: string, email: string, display_name: string, role: Role, active: boolean }
const rows = ref<Row[]>([])
const loading = ref(true)
const error = ref('')
const inviteError = ref('')
const memberSheetError = ref('')
const adding = ref(false)
const form = reactive({ email: '', name: '', role: 'tech' as 'tech' | 'admin' })
const busy = ref(false)
const added = ref<{ email: string, emailSent: boolean } | null>(null)
const editing = ref<Row | null>(null)

function openAdd() {
  inviteError.value = ''
  added.value = null
  adding.value = true
}
function closeAdd() {
  adding.value = false
  inviteError.value = ''
}
function openMember(r: Row) {
  memberSheetError.value = ''
  editing.value = r
}
function closeMember() {
  editing.value = null
  memberSheetError.value = ''
}

const loginLink = (email: string) => `${location.origin}/login?email=${encodeURIComponent(email)}&org=${encodeURIComponent(me.orgId)}`
const roleLabel: Record<Role, string> = { owner: 'Owner', admin: 'Admin', tech: 'Tech' }
const roleIcon: Record<Role, string> = { owner: 'i-lucide-crown', admin: 'i-lucide-shield', tech: 'i-lucide-wrench' }
const roleHelp: Record<Role, string> = {
  owner: 'Everything, including adding admins',
  admin: 'Quotes, pricebook, templates, settings and the team',
  tech: 'Writes and presents quotes; reads the pricebook',
}

async function refresh() {
  loading.value = true
  const { data, error: e } = await supabase.from('members')
    .select('user_id, email, display_name, role, active')
    .eq('org_id', me.orgId).order('active', { ascending: false }).order('created_at')
  loading.value = false
  if (e) { error.value = navigator.onLine ? e.message : 'Connect to the internet to see the team.'; return }
  rows.value = data as Row[]
}
onMounted(refresh)

const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()))

async function invite() {
  busy.value = true
  inviteError.value = ''
  try {
    const result = await api<{ ok: true, userId: string, emailSent?: boolean }>('/api/team/invite', 'POST', { orgId: me.orgId, email: form.email, role: form.role, displayName: form.name })
    added.value = { email: form.email.trim().toLowerCase(), emailSent: result.emailSent === true }
    form.email = ''
    form.name = ''
    form.role = 'tech'
    await refresh()
  } catch (e) {
    inviteError.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function update(r: Row, patch: { role?: 'admin' | 'tech', active?: boolean }) {
  if (patch.active === false && !confirm(`Remove ${r.display_name || r.email}'s access? Their quotes stay. You can turn access back on later.`)) return
  busy.value = true
  memberSheetError.value = ''
  try {
    await api('/api/team/member', 'PATCH', { orgId: me.orgId, userId: r.user_id, ...patch })
    closeMember()
    await refresh()
  } catch (e) {
    memberSheetError.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function shareLink(email: string) {
  const url = loginLink(email)
  const text = `You've been added to ${me.orgName} in SquatchFlow. Open this, enter your email, and type the code we send you:`
  if (navigator.share) {
    try { await navigator.share({ title: 'SquatchFlow', text, url }) } catch { /* cancelled */ }
  } else {
    await navigator.clipboard.writeText(`${text} ${url}`)
    alert('Copied. Paste it into a text to them.')
  }
}
const canEdit = (r: Row) => r.user_id !== me.userId && r.role !== 'owner' && (me.role === 'owner' || r.role === 'tech')
</script>

<template>
  <div>
    <header class="topbar">
      <div class="side"><UButton to="/settings" variant="ghost" color="neutral" size="lg" icon="i-lucide-chevron-left" class="back-btn">Settings</UButton></div>
      <h1>Team</h1>
      <div class="side end"><UButton v-if="can.manage" size="lg" icon="i-lucide-user-plus" class="min-h-11" @click="openAdd">Add</UButton></div>
    </header>

    <div class="page">
      <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" class="mt-2" />

      <div class="list" style="margin-top:8px">
        <div v-if="loading && !rows.length" class="list-row muted">Loading…</div>
        <button v-for="r in rows" :key="r.user_id" class="list-row" :class="{ off: !r.active }" :disabled="!can.manage || !canEdit(r)" @click="openMember(r)">
          <span class="avatar">{{ (r.display_name || r.email).slice(0, 1).toUpperCase() }}</span>
          <span class="grow">
            <div class="name-line"><strong class="name">{{ r.display_name || r.email }}</strong><span v-if="r.user_id === me.userId" class="muted you"> (you)</span></div>
            <div class="sub">{{ r.display_name ? r.email : '' }}{{ !r.active ? ' · No access' : '' }}</div>
          </span>
          <UBadge color="neutral" variant="outline" :icon="roleIcon[r.role]" class="role-badge">{{ roleLabel[r.role] }}</UBadge>
        </button>
      </div>
      <p class="muted" style="font-size:13px;margin:12px 4px">
        <strong>Owner:</strong> {{ roleHelp.owner }}. <strong>Admin:</strong> {{ roleHelp.admin }}. <strong>Tech:</strong> {{ roleHelp.tech }}.
      </p>
    </div>

    <!-- Add someone -->
    <div v-if="adding" class="sheet-backdrop" @click.self="closeAdd">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Add to team</h2><UButton variant="ghost" color="neutral" @click="closeAdd">Close</UButton></div>

        <template v-if="!added">
          <form style="display:grid;gap:14px" @submit.prevent="invite">
            <UFormField label="Name"><UInput v-model="form.name" size="xl" class="w-full" autocapitalize="words" placeholder="Mike Torres" /></UFormField>
            <UFormField label="Email"><UInput v-model="form.email" size="xl" class="w-full" type="email" inputmode="email" autocapitalize="off" placeholder="mike@email.com" /></UFormField>
            <div class="field">
              <span>Role</span>
              <div class="role-pick">
                <UButton type="button" size="xl" :variant="form.role === 'tech' ? 'solid' : 'outline'" :color="form.role === 'tech' ? 'primary' : 'neutral'" @click="form.role = 'tech'">Tech</UButton>
                <UButton type="button" size="xl" :variant="form.role === 'admin' ? 'solid' : 'outline'" :color="form.role === 'admin' ? 'primary' : 'neutral'" :disabled="me.role !== 'owner'" @click="form.role = 'admin'">Admin</UButton>
              </div>
              <p class="muted" style="font-size:13px;margin:6px 2px 0">{{ roleHelp[form.role] }}</p>
            </div>
            <UAlert v-if="inviteError" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="inviteError" />
            <UButton type="submit" block size="xl" class="min-h-12" :loading="busy" :disabled="!validEmail || busy">{{ busy ? 'Adding…' : 'Add to team' }}</UButton>
          </form>
        </template>

        <template v-else>
          <div class="done">
            <div class="tick"><UIcon name="i-lucide-check" class="size-7" /></div>
            <strong>{{ added.email }} is on the team.</strong>
            <p v-if="added.emailSent" class="muted">An invite email was sent to {{ added.email }}. You can also text or share the sign-in link below.</p>
            <p v-else class="muted">Text or share the sign-in link below. They open it, enter their email, and type the code we email them.</p>
            <UButton block size="xl" class="min-h-12" icon="i-lucide-share" @click="shareLink(added.email)">Text or share sign-in link</UButton>
            <UButton block size="lg" variant="ghost" color="neutral" @click="added = null">Add someone else</UButton>
          </div>
        </template>
      </div>
    </div>

    <!-- Edit someone -->
    <div v-if="editing" class="sheet-backdrop" @click.self="closeMember">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>{{ editing.display_name || editing.email }}</h2><UButton variant="ghost" color="neutral" @click="closeMember">Done</UButton></div>
        <p class="muted" style="margin:0 0 14px">{{ editing.email }}</p>
        <template v-if="editing.active">
          <div class="field" style="margin-bottom:16px">
            <span>Role</span>
            <div class="role-pick">
              <UButton size="xl" :variant="editing.role === 'tech' ? 'solid' : 'outline'" :color="editing.role === 'tech' ? 'primary' : 'neutral'" :disabled="busy" @click="update(editing, { role: 'tech' })">Tech</UButton>
              <UButton size="xl" :variant="editing.role === 'admin' ? 'solid' : 'outline'" :color="editing.role === 'admin' ? 'primary' : 'neutral'" :disabled="busy || me.role !== 'owner'" @click="update(editing, { role: 'admin' })">Admin</UButton>
            </div>
          </div>
          <UButton block size="xl" color="neutral" variant="outline" icon="i-lucide-share" class="min-h-12" @click="shareLink(editing.email)">Share sign-in link again</UButton>
          <UButton block size="xl" color="error" variant="outline" icon="i-lucide-user-x" class="min-h-12 mt-2.5" :disabled="busy" @click="update(editing, { active: false })">Remove access</UButton>
        </template>
        <template v-else>
          <p>This person can't sign in or see anything. Their past quotes are kept.</p>
          <UButton block size="xl" class="min-h-12" icon="i-lucide-user-check" :disabled="busy" @click="update(editing, { active: true })">Give access again</UButton>
        </template>
        <UAlert v-if="memberSheetError" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="memberSheetError" class="mt-3" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.back-btn { padding-left: 4px; }
.avatar { flex: 0 0 40px; height: 40px; border-radius: 50%; background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 700; }
.name-line { display: flex; min-width: 0; }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you { flex: none; white-space: pre; }
.off { opacity: .55; }
.list-row:disabled { opacity: 1; cursor: default; }
.list-row.off:disabled { opacity: .55; }
.role-pick { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.role-badge { flex: 0 0 auto; white-space: nowrap; }
.done { display: grid; gap: 10px; text-align: center; padding: 8px 0; }
.done p { margin: 0 0 6px; line-height: 1.45; }
.tick { width: 52px; height: 52px; border-radius: 50%; background: var(--green); color: var(--color-on-primary); display: grid; place-items: center; font-size: var(--qm-text-2xl); font-weight: 900; margin: 0 auto 4px; }
</style>
