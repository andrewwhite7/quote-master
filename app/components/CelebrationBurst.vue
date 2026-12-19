<script setup lang="ts">
import { computed } from 'vue'
import { motionAllowed } from '~/utils/motion'

// Light one-shot burst around the Approved / Paid check. Pointer-events
// stay off so tapping and reading are never blocked. Hidden under
// prefers-reduced-motion: reduce.
const props = withDefaults(defineProps<{
  animate?: boolean
}>(), { animate: true })

const dots = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
const show = computed(() => props.animate && motionAllowed())
</script>

<template>
  <div
    v-if="show"
    class="burst"
    aria-hidden="true"
    data-testid="celebration-burst"
  >
    <span
      v-for="n in dots"
      :key="n"
      class="burst-dot"
      :style="{ '--burst-i': String(n) }"
    />
  </div>
</template>

<style scoped>
.burst {
  position: absolute;
  inset: -28px;
  pointer-events: none;
  overflow: visible;
}
.burst-dot {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 7px;
  height: 7px;
  margin: -3.5px 0 0 -3.5px;
  border-radius: 50%;
  background: var(--green);
  opacity: 0;
}
.burst-dot:nth-child(3n) { background: var(--navy); width: 6px; height: 6px; }
.burst-dot:nth-child(3n + 1) { background: var(--gold, #c9a227); }
@media (prefers-reduced-motion: no-preference) {
  .burst-dot {
    animation: burst-pop var(--motion-sheet, 250ms) var(--motion-ease, ease-out) forwards;
  }
}
@keyframes burst-pop {
  0% {
    opacity: 0;
    transform: rotate(calc(var(--burst-i) * 36deg)) translateY(0) scale(.4);
  }
  35% { opacity: .9; }
  100% {
    opacity: 0;
    transform: rotate(calc(var(--burst-i) * 36deg)) translateY(-42px) scale(1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .burst { display: none; }
  .burst-dot { animation: none; }
}
html.dark .burst-dot { background: var(--ui-success, #5ee9b5); }
html.dark .burst-dot:nth-child(3n) { background: var(--ink-2); }
html.dark .burst-dot:nth-child(3n + 1) { background: var(--ui-warning, #ffd230); }
</style>
