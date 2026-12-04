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
const adding = ref(false)
const form = reactive({ email: '', name: '', role: 'tech' as 'tech' | 'admin' })
const busy = ref(false)
const added = ref<{ email: string } | null>(null)
const editing = ref<Row | null>(null)

const loginLink = (email: string) => `${location.origin}/login?email=${encodeURIComponent(email)}`
const roleLabel: Record<Role, string> = { owner: 'Owner', admin: 'Admin', tech: 'Tech' }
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
  error.value = ''
  try {
    await api('/api/team/invite', 'POST', { orgId: me.orgId, email: form.email, role: form.role, displayName: form.name })
    added.value = { email: form.email.trim().toLowerCase() }
    form.email = ''
    form.name = ''
    form.role = 'tech'
    await refresh()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function update(r: Row, patch: { role?: 'admin' | 'tech', active?: boolean }) {
  if (patch.active === false && !confirm(`Remove ${r.display_name || r.email}'s access? Their quotes stay. You can turn access back on later.`)) return
  busy.value = true
  error.value = ''
  try {
    await api('/api/team/member', 'PATCH', { orgId: me.orgId, userId: r.user_id, ...patch })
    editing.value = null
    await refresh()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function shareLink(email: string) {
  const url = loginLink(email)
  const text = `You've been added to ${me.orgName} in Quote Master. Open this, enter your email, and type the code we send you:`
  if (navigator.share) {
    try { await navigator.share({ title: 'Quote Master', text, url }) } catch { /* cancelled */ }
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
      <div class="side"><NuxtLink to="/settings" class="btn ghost sm" style="padding-left:4px">‹ Settings</NuxtLink></div>
      <h1>Team</h1>
      <div class="side end"><button v-if="can.manage" class="btn primary sm" @click="adding = true; added = null">+ Add</button></div>
    </header>

    <div class="page">
      <p v-if="error" class="err">{{ error }}</p>

      <div class="list" style="margin-top:8px">
        <div v-if="loading && !rows.length" class="list-row muted">Loading…</div>
        <button v-for="r in rows" :key="r.user_id" class="list-row" :class="{ off: !r.active }" :disabled="!can.manage || !canEdit(r)" @click="editing = r">
          <span class="avatar">{{ (r.display_name || r.email).slice(0, 1).toUpperCase() }}</span>
          <span class="grow">
            <strong>{{ r.display_name || r.email }}</strong><span v-if="r.user_id === me.userId" class="muted"> (you)</span>
            <div class="sub">{{ r.display_name ? r.email : '' }}{{ !r.active ? ' · No access' : '' }}</div>
          </span>
          <span class="chip" :class="r.role === 'tech' ? 'draft' : r.role === 'admin' ? 'sent' : 'approved'">{{ roleLabel[r.role] }}</span>
        </button>
      </div>
      <p class="muted" style="font-size:13px;margin:12px 4px">
        <strong>Owner:</strong> {{ roleHelp.owner }}. <strong>Admin:</strong> {{ roleHelp.admin }}. <strong>Tech:</strong> {{ roleHelp.tech }}.
      </p>
    </div>

    <!-- Add someone -->
    <div v-if="adding" class="sheet-backdrop" @click.self="adding = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Add to team</h2><button class="btn ghost sm" @click="adding = false">Close</button></div>

        <template v-if="!added">
          <form style="display:grid;gap:14px" @submit.prevent="invite">
            <label class="field"><span>Name</span><input v-model="form.name" class="input" autocapitalize="words" placeholder="Mike Torres"></label>
            <label class="field"><span>Email</span><input v-model="form.email" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="mike@email.com"></label>
            <div class="field">
              <span>Role</span>
              <div class="seg">
                <button type="button" :class="{ on: form.role === 'tech' }" @click="form.role = 'tech'">Tech</button>
                <button type="button" :class="{ on: form.role === 'admin' }" :disabled="me.role !== 'owner'" @click="form.role = 'admin'">Admin</button>
              </div>
              <p class="muted" style="font-size:13px;margin:6px 2px 0">{{ roleHelp[form.role] }}</p>
            </div>
            <p v-if="error" class="err" style="margin:0">{{ error }}</p>
            <button class="btn primary block" style="min-height:50px" :disabled="!validEmail || busy">{{ busy ? 'Adding…' : 'Add to team' }}</button>
          </form>
        </template>

        <template v-else>
          <div class="done">
            <div class="tick">✓</div>
            <strong>{{ added.email }} is on the team.</strong>
            <p class="muted">Send them the sign-in link. They open it, enter their email, and type the code we email them.</p>
            <button class="btn primary block" style="min-height:50px" @click="shareLink(added.email)">Text or share sign-in link</button>
            <button class="btn ghost block" @click="added = null">Add someone else</button>
          </div>
        </template>
      </div>
    </div>

    <!-- Edit someone -->
    <div v-if="editing" class="sheet-backdrop" @click.self="editing = null">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>{{ editing.display_name || editing.email }}</h2><button class="btn ghost sm" @click="editing = null">Done</button></div>
        <p class="muted" style="margin:0 0 14px">{{ editing.email }}</p>
        <template v-if="editing.active">
          <div class="field" style="margin-bottom:16px">
            <span>Role</span>
            <div class="seg">
              <button :class="{ on: editing.role === 'tech' }" :disabled="busy" @click="update(editing, { role: 'tech' })">Tech</button>
              <button :class="{ on: editing.role === 'admin' }" :disabled="busy || me.role !== 'owner'" @click="update(editing, { role: 'admin' })">Admin</button>
            </div>
          </div>
          <button class="btn block" @click="shareLink(editing.email)">Share sign-in link again</button>
          <button class="btn danger block" style="margin-top:10px" :disabled="busy" @click="update(editing, { active: false })">Remove access</button>
        </template>
        <template v-else>
          <p>This person can't sign in or see anything. Their past quotes are kept.</p>
          <button class="btn primary block" :disabled="busy" @click="update(editing, { active: true })">Give access again</button>
        </template>
        <p v-if="error" class="err">{{ error }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.avatar { flex: 0 0 40px; height: 40px; border-radius: 50%; background: var(--navy-soft); color: var(--navy); display: grid; place-items: center; font-weight: 700; }
.off { opacity: .55; }
.list-row:disabled { opacity: 1; cursor: default; }
.list-row.off:disabled { opacity: .55; }
.err { margin: 10px 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; font-size: var(--text-md); }
.done { display: grid; gap: 10px; text-align: center; padding: 8px 0; }
.done p { margin: 0 0 6px; line-height: 1.45; }
.tick { width: 52px; height: 52px; border-radius: 50%; background: var(--green); color: var(--color-on-primary); display: grid; place-items: center; font-size: var(--qm-text-2xl); font-weight: 900; margin: 0 auto 4px; }
</style>
