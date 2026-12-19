<script setup lang="ts">
import { SPLIT_EMPTY } from '~/utils/splitView'

// Wide screens keep the list beside the detail. Narrow screens render only
// the current route, so phone and iPad portrait stay list → full-screen detail.
const { wide, kind, pane, listWidth } = useSplitView()
const empty = computed(() => (kind.value ? SPLIT_EMPTY[kind.value] : null))
const listLabel = computed(() => kind.value === 'jobs' ? 'Jobs' : kind.value === 'quotes' ? 'Quotes' : 'Customers')
const showList = computed(() => !!kind.value && (wide.value || pane.value === 'list'))
const showDetail = computed(() => !!kind.value && (wide.value || pane.value === 'detail'))

watch([kind, wide, listWidth], () => {
  if (!import.meta.client) return
  const root = document.documentElement
  if (kind.value && wide.value) {
    root.dataset.splitView = kind.value
    root.style.setProperty('--split-list-w', `${listWidth.value}px`)
  } else {
    delete root.dataset.splitView
    root.style.removeProperty('--split-list-w')
  }
}, { immediate: true })

onUnmounted(() => {
  if (!import.meta.client) return
  delete document.documentElement.dataset.splitView
  document.documentElement.style.removeProperty('--split-list-w')
})
</script>

<template>
  <div v-if="kind" class="split-view" :data-kind="kind" :data-pane="pane" :class="{ wide }">
    <aside v-if="showList" class="split-list" :aria-label="listLabel">
      <slot v-if="pane === 'list'" />
      <JobsBoard v-else-if="kind === 'jobs'" />
      <QuotesBoard v-else-if="kind === 'quotes'" />
      <CustomersBoard v-else />
    </aside>
    <section v-if="showDetail" class="split-detail" :aria-label="pane === 'detail' ? undefined : `${listLabel} detail`">
      <slot v-if="pane === 'detail'" />
      <div v-else-if="empty" class="split-empty">
        <EmptyState :icon="empty.icon" :title="empty.title">{{ empty.body }}</EmptyState>
      </div>
    </section>
  </div>
  <slot v-else />
</template>

<style scoped>
.split-view { min-width: 0; max-width: 100%; }
.split-list, .split-detail { min-width: 0; max-width: 100%; }
.split-empty { padding: calc(var(--safe-top) + 24px) 16px 24px; }

@media (min-width: 1024px) {
  .split-view.wide {
    display: grid;
    grid-template-columns: var(--split-list-w, 380px) minmax(0, 1fr);
    height: calc(100dvh - var(--update-h, 0px));
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
  }
  .split-list {
    overflow: auto;
    overscroll-behavior: contain;
    background: var(--color-surface);
    border-right: 1px solid var(--line);
  }
  .split-detail {
    overflow: auto;
    overscroll-behavior: contain;
    min-width: 0;
    background: var(--bg);
    container-type: inline-size;
  }
  @container (max-width: 560px) {
    .split-detail :deep(.grid2) { grid-template-columns: 1fr; }
  }
  .split-empty {
    min-height: 100%;
    display: grid;
    place-items: center;
    padding: 32px 24px;
  }
  .split-list :deep(.page) { max-width: none; margin: 0; }
  .split-list :deep(.row) { flex-wrap: wrap; }
  .split-list :deep(.large-title) { font-size: var(--qm-text-2xl); }
  .split-list :deep(.pills) { flex-wrap: wrap; overflow-x: visible; }
}

@media print {
  .split-list, .split-empty { display: none !important; }
  .split-view.wide { display: block; height: auto; overflow: visible; }
  .split-detail { overflow: visible; }
}
</style>
