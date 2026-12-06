<script setup lang="ts">
// Not a real link: /view only works as /view#<quote>. Someone typed or
// trimmed one (e.g. /view/<quote id>). Say so instead of a bare 404.
definePageMeta({ layout: false, colorMode: 'light' })
useHead({ title: 'Quote link didn’t open' })
</script>
<template>
  <div class="page" style="text-align:center;padding-top:80px">
    <h2>This quote link didn't open</h2>
    <p class="muted">It may have been cut off or typed by hand. Ask for the link to be sent again.</p>
  </div>
</template>
