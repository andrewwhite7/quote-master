<script setup lang="ts">
import { isNativeApp } from '~/utils/nativeApp'
import { isIOS } from '~/utils/myDay'
import { appHandoffVisible } from '~/utils/appHandoff'

const config = useRuntimeConfig()
const pending = useState('pending-app-prompt', () => false)
const dismissed = 'sf:signup-app-dismissed'
const visible = ref(false)
const tried = ref(false)
if (pending.value) {
  pending.value = false
  const allowed = appHandoffVisible(config.public, {
    native: isNativeApp(),
    ios: isIOS(),
    android: /Android/i.test(navigator.userAgent),
  })
  if (allowed) {
    visible.value = true
    try {
      visible.value = !sessionStorage.getItem(dismissed)
    } catch { /* Storage may be disabled. The pending flag is already consumed. */ }
  }
}

function dismiss() {
  visible.value = false
  try {
    sessionStorage.setItem(dismissed, '1')
  } catch { /* Dismiss locally even without storage. */ }
}
</script>

<template>
  <aside v-if="visible" class="card app-prompt" aria-labelledby="app-prompt-title">
    <h2 id="app-prompt-title">SquatchFlow works best in the app</h2>
    <p>Sign in again in the app with the same email. Your browser sign-in won’t carry over.</p>
    <div class="choices">
      <a class="btn primary" href="https://open.squatchflow.com/continue" @click="tried = true">Open the app</a>
      <button type="button" class="btn ghost" @click="dismiss">Not now</button>
    </div>
    <p v-if="tried" role="status">If the app didn’t open, you can keep using SquatchFlow here.</p>
  </aside>
</template>

<style scoped>
.app-prompt { padding: 16px; margin-bottom: 16px; text-align: left; }
h2 { font-size: 18px; font-weight: 700; line-height: 1.3; margin: 0; }
p { font-size: 15px; line-height: 1.45; margin: 8px 0 16px; }
.choices { display: flex; flex-wrap: wrap; gap: 8px; }
a { flex: 1; text-decoration: none; }
</style>
