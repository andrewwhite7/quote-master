<script setup lang="ts">
// One-shot check-draw for the Approved / Paid confirmation. No looping, no
// library. Under prefers-reduced-motion the mark is a static check.
withDefaults(defineProps<{
  size?: number
  /** When false, skip the draw even if motion is allowed. */
  animate?: boolean
}>(), { size: 72, animate: true })
</script>

<template>
  <svg
    class="check-draw"
    :class="{ 'is-animated': animate }"
    :width="size"
    :height="size"
    viewBox="0 0 72 72"
    aria-hidden="true"
    data-testid="check-draw"
    :data-animate="animate ? 'true' : 'false'"
  >
    <circle class="check-draw-ring" cx="36" cy="36" r="33" />
    <path class="check-draw-mark" d="M22 37.5 31.5 47 50.5 26" />
  </svg>
</template>

<style scoped>
.check-draw {
  display: block;
  flex: 0 0 auto;
  transform-origin: center;
}
.check-draw-ring { fill: var(--green); stroke: none; }
.check-draw-mark {
  fill: none;
  stroke: #fff;
  stroke-width: 4;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 46;
  stroke-dashoffset: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .check-draw.is-animated { animation: check-draw-pop var(--motion-fast, 150ms) ease-out; }
  .check-draw.is-animated .check-draw-mark {
    stroke-dashoffset: 46;
    /* Draw with the pop so the whole mark finishes inside 250ms. */
    animation: check-draw-stroke var(--motion-sheet, 250ms) ease-out forwards;
  }
}
@keyframes check-draw-pop {
  from { transform: scale(.86); opacity: 0; }
  to { transform: none; opacity: 1; }
}
@keyframes check-draw-stroke { to { stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) {
  .check-draw,
  .check-draw-mark { animation: none; }
  .check-draw-mark { stroke-dashoffset: 0; }
}
html.dark .check-draw-ring { fill: none; stroke: var(--ui-success, #5ee9b5); stroke-width: 3; }
html.dark .check-draw-mark { stroke: var(--ui-success, #5ee9b5); }
</style>
