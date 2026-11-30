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
  if (confirm('Reset templates and pricebook to the built-in TrueSafe defaults? Your quotes are kept, but any items or templates you created are removed.')) {
    resetTemplates()
    msg.value = 'Templates and pricebook reset.'
  }
}
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <h1 class="large-title">Settings</h1>

      <div class="section-title">Business · shown on every quote</div>
      <div class="card pad grid2">
        <label class="field"><span>Business name</span><input v-model="s.businessName" class="input"></label>
        <label class="field"><span>Prepared by</span><input v-model="s.preparedBy" class="input" placeholder="Your name"></label>
        <label class="field"><span>Phone · approvals are texted here</span><input v-model="s.phone" class="input" type="tel"></label>
        <label class="field"><span>Email</span><input v-model="s.email" class="input" type="email"></label>
        <label class="field"><span>Website</span><input v-model="s.website" class="input"></label>
        <label class="field"><span>License # (optional)</span><input v-model="s.license" class="input"></label>
      </div>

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
          <label class="field"><span>Next quote number</span><input v-model.number="s.nextNumber" class="input" inputmode="numeric"></label>
        </div>
      </div>

      <div class="section-title">While editing</div>
      <div class="card pad">
        <label class="toggle"><input v-model="s.showMargins" type="checkbox">Show my costs and gross margin</label>
        <p class="muted" style="font-size:13px;margin:4px 0 0">Costs are never shown to customers or included in shared links.</p>
      </div>

      <div class="section-title">Backup</div>
      <div class="card pad">
        <p class="muted" style="margin:0 0 14px;font-size:14px">
          Quotes, pricebook and templates are stored on this device only. Download a backup now and then. Restore it on another device to move your data.
        </p>
        <div class="row" style="flex-wrap:wrap">
          <button class="btn" @click="download">Download backup</button>
          <label class="btn">Restore backup<input type="file" accept="application/json,.json" hidden @change="upload"></label>
          <span class="spacer" />
          <button class="btn danger" @click="reset">Reset pricebook</button>
        </div>
        <p v-if="msg" style="margin:12px 0 0;font-weight:600">{{ msg }}</p>
      </div>
    </div>
  </div>
</template>
