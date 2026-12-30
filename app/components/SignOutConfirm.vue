<script setup lang="ts">
defineProps<{ open: boolean, unsaved: number }>()
defineEmits<{ (e: 'confirm'): void, (e: 'cancel'): void }>()
</script>

<template>
  <div v-if="open" class="sheet-backdrop" @click.self="$emit('cancel')">
    <div class="sheet" role="alertdialog" aria-labelledby="sign-out-h" aria-describedby="sign-out-d" data-testid="sign-out-warning">
      <div class="grab" />
      <h2 id="sign-out-h" style="font-size:21px;margin:4px 0 8px">Sign out?</h2>
      <p id="sign-out-d" style="margin:0 0 16px;color:var(--ink-2)">
        <template v-if="unsaved > 0">{{ unsaved }} change(s) haven't uploaded yet and will be lost if you sign out.</template>
        <template v-else>You'll leave this company on this device.</template>
      </p>
      <button type="button" class="btn danger block" data-testid="sign-out-confirm" @click="$emit('confirm')">Sign out anyway</button>
      <button type="button" class="btn soft block" style="margin-top:8px" data-testid="sign-out-cancel" @click="$emit('cancel')">Stay signed in</button>
    </div>
  </div>
</template>

<style scoped>
.btn.block { width: 100%; min-height: 48px; }
</style>
