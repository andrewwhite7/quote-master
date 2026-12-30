<script setup lang="ts">
// Multi-select of team members as chips. Tap toggles. Tap targets are 44px.
import { memberLabel, type TeamMember } from '~/composables/useTeam'

const props = defineProps<{
  members: TeamMember[]
  modelValue: string[]
  /** Former members still on the job, shown so they can be removed. */
  extras?: Array<{ userId: string, name: string }>
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [ids: string[]] }>()

const selected = computed(() => new Set(props.modelValue))
const extras = computed(() => (props.extras ?? []).filter((x) => !props.members.some((m) => m.userId === x.userId)))

function toggle(id: string) {
  if (props.disabled) return
  const next = selected.value.has(id)
    ? props.modelValue.filter((x) => x !== id)
    : [...props.modelValue, id]
  emit('update:modelValue', next)
}
</script>

<template>
  <div class="assignee-picker" role="group" aria-label="Assigned to" data-testid="assignee-picker">
    <p v-if="!modelValue.length" class="none">Unassigned</p>
    <div class="chips">
      <button
        v-for="m in members"
        :key="m.userId"
        type="button"
        class="chip-btn"
        :class="{ on: selected.has(m.userId) }"
        :aria-pressed="selected.has(m.userId)"
        :disabled="disabled"
        :data-assignee="m.userId"
        @click="toggle(m.userId)"
      >{{ memberLabel(m) }}</button>
      <button
        v-for="x in extras"
        :key="x.userId"
        type="button"
        class="chip-btn"
        :class="{ on: selected.has(x.userId) }"
        :aria-pressed="selected.has(x.userId)"
        :disabled="disabled"
        :data-assignee="x.userId"
        @click="toggle(x.userId)"
      >{{ x.name }}</button>
    </div>
  </div>
</template>

<style scoped>
.assignee-picker { min-width: 0; }
.none { margin: 0 0 8px; color: var(--ink-2); font-size: var(--text-md); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip-btn {
  min-height: 44px; min-width: 44px; padding: 0 14px;
  border: 1px solid var(--sf-border, var(--line));
  background: var(--sf-surface, var(--color-surface));
  color: var(--sf-ink, var(--ink));
  border-radius: var(--radius-full);
  font-size: var(--text-md); font-weight: 600;
  text-transform: none; touch-action: manipulation;
}
.chip-btn.on {
  background: var(--navy); border-color: var(--navy); color: var(--color-on-primary);
}
html.dark .chip-btn.on {
  background: var(--color-secondary); border-color: var(--color-secondary); color: var(--color-on-secondary);
}
.chip-btn:disabled { opacity: .55; }
.chip-btn:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
</style>
