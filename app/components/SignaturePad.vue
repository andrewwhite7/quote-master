<script setup lang="ts">
const canvas = ref<HTMLCanvasElement>()
const empty = ref(true)
let ctx: CanvasRenderingContext2D | null = null
let drawing = false
let last: { x: number, y: number } | null = null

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
  empty.value = true
}

const pos = (e: PointerEvent) => {
  const r = canvas.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function down(e: PointerEvent) {
  canvas.value!.setPointerCapture(e.pointerId)
  drawing = true
  last = pos(e)
}
function move(e: PointerEvent) {
  if (!drawing || !ctx || !last) return
  const p = pos(e)
  ctx.beginPath()
  ctx.moveTo(last.x, last.y)
  ctx.lineTo(p.x, p.y)
  ctx.stroke()
  last = p
  empty.value = false
}
function up() {
  drawing = false
  last = null
}

onMounted(size)

defineExpose({
  empty,
  clear: size,
  toDataURL: () => (empty.value ? undefined : canvas.value?.toDataURL('image/png')),
})
</script>

<template>
  <canvas
    ref="canvas" class="sig"
    @pointerdown.prevent="down" @pointermove.prevent="move" @pointerup="up" @pointercancel="up"
  />
</template>

<style scoped>
.sig {
  width: 100%; height: 170px; display: block; touch-action: none;
  border: 1px dashed #334155; border-radius: var(--qm-radius-md); background: #ffffff;
}
</style>
