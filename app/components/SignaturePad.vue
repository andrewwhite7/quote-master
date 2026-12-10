<script setup lang="ts">
const emit = defineEmits<{ change: [empty: boolean], activate: [], drawn: [] }>()

const canvas = ref<HTMLCanvasElement>()
const empty = ref(true)
let ctx: CanvasRenderingContext2D | null = null
let drawing = false
let last: { x: number, y: number } | null = null

function setEmpty(next: boolean) {
  if (empty.value === next) return
  empty.value = next
  emit('change', next)
}

function size() {
  const c = canvas.value!
  const r = c.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  c.width = r.width * dpr
  c.height = r.height * dpr
  ctx = c.getContext('2d')!
  ctx.scale(dpr, dpr)
  // Fixed paper in both themes. #0f1b2a on #ffffff is about 16:1.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, r.width, r.height)
  ctx.lineWidth = 2.4
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#0f1b2a'
  setEmpty(true)
}

const pos = (e: PointerEvent) => {
  const r = canvas.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function down(e: PointerEvent) {
  canvas.value!.setPointerCapture(e.pointerId)
  drawing = true
  last = pos(e)
  // Freehand stroke replaces a typed signature as the source of truth.
  emit('drawn')
}
function move(e: PointerEvent) {
  if (!drawing || !ctx || !last) return
  const p = pos(e)
  ctx.beginPath()
  ctx.moveTo(last.x, last.y)
  ctx.lineTo(p.x, p.y)
  ctx.stroke()
  last = p
  setEmpty(false)
}
function up() {
  drawing = false
  last = null
}

/** Draw the typed name as a signature image so keyboard users can approve. */
function applyTypedName(name: string) {
  const trimmed = name.trim()
  if (trimmed.length < 2 || !canvas.value) return false
  size()
  if (!ctx) return false
  const r = canvas.value.getBoundingClientRect()
  const sizePx = Math.min(42, Math.max(28, r.height * 0.38))
  ctx.fillStyle = '#0f1b2a'
  ctx.font = `italic ${sizePx}px "Segoe Script", "Apple Chancery", "Palatino Linotype", cursive, serif`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(trimmed, 20, r.height / 2, r.width - 40)
  setEmpty(false)
  return true
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Enter' && e.key !== ' ') return
  // Drawing needs a pointer. Enter/Space asks the parent to apply the typed name.
  e.preventDefault()
  emit('activate')
}

onMounted(() => {
  size()
  emit('change', empty.value)
})

defineExpose({
  empty,
  clear: size,
  applyTypedName,
  toDataURL: () => (empty.value ? undefined : canvas.value?.toDataURL('image/png')),
})
</script>

<template>
  <canvas
    ref="canvas"
    class="sig"
    tabindex="0"
    aria-label="Signature pad. Draw your signature, or press Enter to use your typed name."
    @pointerdown.prevent="down"
    @pointermove.prevent="move"
    @pointerup="up"
    @pointercancel="up"
    @keydown="onKey"
  />
</template>

<style scoped>
.sig {
  width: 100%; height: 170px; display: block; touch-action: none;
  border: 1px dashed #334155; border-radius: var(--qm-radius-md); background: #ffffff;
}
.sig:focus-visible {
  outline: 3px solid var(--blue, #2563eb);
  outline-offset: 2px;
}
</style>
