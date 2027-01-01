<script setup lang="ts">
// iOS-style row: swipe left to reveal Delete; swipe all the way to delete.
// Vertical scrolling is untouched (touch-action: pan-y), and a swipe never
// counts as a tap on the row.
const props = withDefaults(defineProps<{ to: string, actionLabel?: string, selected?: boolean, actionable?: boolean }>(), { actionable: true })
const emit = defineEmits<{ action: [] }>()

const ACTION_W = 92
const el = ref<HTMLElement>()
const x = ref(0)
const dragging = ref(false)
let startX = 0, startY = 0, baseX = 0, axis: 'x' | 'y' | null = null, moved = false

function down(e: PointerEvent) {
  if (!props.actionable) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  startX = e.clientX; startY = e.clientY; baseX = x.value; axis = null; moved = false
}
function move(e: PointerEvent) {
  if (startX === 0 && startY === 0) return
  const dx = e.clientX - startX, dy = e.clientY - startY
  if (!axis) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
    axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
    if (axis === 'x') {
      dragging.value = true
      // Keep getting this finger's moves even if it slides off the row.
      // Some pointers can't be captured; the swipe still works without it.
      try { el.value?.setPointerCapture(e.pointerId) } catch { /* fine */ }
    }
  }
  if (axis !== 'x') return
  moved = true
  x.value = Math.min(0, baseX + dx)
}
function up() {
  if (axis === 'x') {
    const w = el.value?.clientWidth ?? 400
    if (-x.value > w * 0.6) { x.value = -w; setTimeout(() => emit('action'), 160) }
    else x.value = -x.value > ACTION_W / 2 ? -ACTION_W : 0
  }
  dragging.value = false
  startX = startY = 0
  axis = null
}
function click(e: MouseEvent) {
  if (moved || x.value !== 0) { e.preventDefault(); e.stopPropagation(); if (!moved) x.value = 0 }
  moved = false
}
function close() { x.value = 0 }
defineExpose({ close })
</script>

<template>
  <div ref="el" class="swipe" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up">
    <button v-if="props.actionable" class="action" :style="{ width: Math.max(ACTION_W, -x) + 'px' }" tabindex="-1" @click="emit('action')">
      {{ props.actionLabel ?? 'Delete' }}
    </button>
    <NuxtLink :to="props.to" class="list-row front" :class="{ dragging, selected: props.selected }" :aria-current="props.selected ? 'page' : undefined" :style="{ transform: `translateX(${x}px)` }" draggable="false" @click.capture="click">
      <slot />
    </NuxtLink>
  </div>
</template>

<style scoped>
.swipe { position: relative; overflow: hidden; touch-action: pan-y; }
.front { border-bottom: 0; position: relative; z-index: 1; transition: transform .22s cubic-bezier(.2, .8, .2, 1); user-select: none; -webkit-user-select: none; }
.front.dragging { transition: none; }
.front.selected {
  background: color-mix(in srgb, var(--ui-primary) 10%, var(--sf-surface, var(--color-surface)));
  box-shadow: inset 3px 0 0 var(--ui-primary);
}
.action {
  position: absolute; top: 0; right: 0; bottom: 0; border: 0; background: var(--red); color: var(--color-on-primary);
  font-weight: 700; font-size: var(--text-body); display: flex; align-items: center; justify-content: flex-end; padding-right: 20px;
}
</style>
