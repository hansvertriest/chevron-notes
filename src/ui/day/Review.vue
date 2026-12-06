<script setup lang="ts">
/** The end-of-day review, opened by `/wrap`. A placeholder until the review itself is built (M5). */

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="review" role="dialog" aria-label="End-of-day review" @keydown.esc="emit('close')">
    <b>End-of-day review</b>
    <p>Estimate against actual, and what moves to tomorrow, come here soon.</p>
    <button class="btn" type="button" @click="emit('close')">Close</button>
  </div>
</template>

<style scoped>
.review {
  position: absolute;
  left: 50%;
  top: 90px;
  transform: translateX(-50%);
  z-index: 9;
  width: min(420px, calc(100% - 24px));
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: var(--shadow);
}
p {
  color: var(--muted);
  font-size: 12.5px;
}
</style>
