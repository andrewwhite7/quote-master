<script setup lang="ts">
const { state, exportAll, importAll, resetTemplates } = useStore()
const s = state.settings
const msg = ref('')

function download() {
  const blob = new Blob([exportAll()], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `quote-master-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}
async function upload(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f) return
  if (!confirm('Replace everything on this device with the backup?')) return
  try {
    importAll(await f.text())
    msg.value = 'Backup restored.'
  } catch (err) {
    msg.value = (err as Error).message
  }
}
function reset() {
  if (confirm('Reset templates and pricebook to the built-in defaults? Your quotes are kept.')) {
    resetTemplates()
    msg.value = 'Templates and pricebook reset.'
  }
}
</script>

<template>
  <div>
    <header class="topbar">
      <NuxtLink to="/" class="btn ghost sm" style="padding-left:0">‹ Quotes</NuxtLink>
      <h1 style="text-align:center">Settings</h1>
      <span style="width:70px" />
    </header>
    <div class="page">
      <div class="section-title">Shown on every quote</div>
      <div class="card grid2" style="padding:14px">
        <label class="field"><span>Business name</span><input v-model="s.businessName" class="input"></label>
        <label class="field"><span>Phone (approvals text here)</span><input v-model="s.phone" class="input" type="tel"></label>
        <label class="field"><span>Email</span><input v-model="s.email" class="input" type="email"></label>
        <label class="field"><span>Website</span><input v-model="s.website" class="input"></label>
        <label class="field"><span>License # (optional)</span><input v-model="s.license" class="input"></label>
        <label class="field"><span>Quote valid for (days)</span><input v-model.number="s.validDays" class="input" inputmode="numeric"></label>
        <label class="field" style="grid-column:1/-1"><span>Terms</span><textarea v-model="s.terms" class="input" rows="3" /></label>
      </div>

      <div class="section-title">App</div>
      <div class="card" style="padding:14px;display:grid;gap:12px">
        <label class="field"><span>Next quote number</span><input v-model.number="s.nextNumber" class="input" inputmode="numeric" style="max-width:160px"></label>
        <label class="row" style="font-size:15px">
          <input v-model="s.showMargins" type="checkbox" style="width:20px;height:20px">
          Show costs and gross margin while editing (never shown to customers)
        </label>
      </div>

      <div class="section-title">Backup</div>
      <div class="card" style="padding:14px">
        <p class="muted" style="margin:0 0 12px;font-size:14px">
          Everything is stored on this device only. Download a backup now and then, and use it to move your data to another device.
        </p>
        <div class="row" style="flex-wrap:wrap">
          <button class="btn" @click="download">Download backup</button>
          <label class="btn">Restore backup<input type="file" accept="application/json,.json" hidden @change="upload"></label>
          <span class="spacer" />
          <button class="btn danger" @click="reset">Reset templates</button>
        </div>
        <p v-if="msg" style="margin:12px 0 0;font-weight:600">{{ msg }}</p>
      </div>
    </div>
  </div>
</template>
