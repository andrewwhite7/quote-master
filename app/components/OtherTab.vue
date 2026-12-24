<script setup lang="ts">
import { resumePausedStore } from '~/composables/useStore'
import { handoffFailed, takingOver, useHere } from '~/utils/tabLock'
import { photoHoldError } from '~/utils/photoDefer'

async function takeOver() {
  await useHere()
  resumePausedStore()
}
</script>

<template>
  <div class="tab-lock" role="alertdialog" aria-modal="true" aria-labelledby="tab-lock-title">
    <h1 id="tab-lock-title" class="large-title">SquatchFlow is open in another tab</h1>
    <p>This tab is paused so it doesn't overwrite changes from the other one.</p>
    <p v-if="photoHoldError" class="warn-box" role="status">{{ photoHoldError }}</p>
    <button type="button" class="btn primary" :disabled="takingOver" @click="takeOver">
      {{ takingOver ? 'Taking over…' : 'Use here' }}
    </button>
    <p v-if="handoffFailed" class="warn-box" role="status">The other tab didn't answer. Close it, then try Use here again.</p>
  </div>
</template>

<style scoped>
.tab-lock {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: calc(var(--safe-top) + 24px) 24px calc(var(--safe-bottom) + 24px);
  text-align: center;
  background: var(--bg);
  color: var(--ink);
  box-sizing: border-box;
}
.tab-lock h1 { margin: 0 0 4px; }
.tab-lock p { max-width: 36ch; margin: 0; color: var(--ink-2); }
.tab-lock .warn-box { text-align: left; }
</style>
