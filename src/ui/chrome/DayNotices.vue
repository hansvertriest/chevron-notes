<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useDayStore } from '../state/dayStore'
import ReminderNotice from './ReminderNotice.vue'

/**
 * The day's messages, in both views: a passing notice (something failed), a
 * finished todo with Undo for a few seconds, and an alert that stays until
 * it is dismissed (the timer stopped at midnight). The block-end reminder
 * comes first.
 */

const NOTICE_MS = 4000
const UNDO_MS = 6000

const day = useDayStore()

const toast = ref<string | null>(null)
let toastTimer = 0
watch(day.notice, (n) => {
  if (!n) return
  toast.value = n
  day.notice.value = null
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (toast.value = null), NOTICE_MS)
})

let undoTimer = 0
watch(day.undoable, (u) => {
  clearTimeout(undoTimer)
  if (u) undoTimer = window.setTimeout(() => (day.undoable.value = null), UNDO_MS)
})

function undo() {
  const u = day.undoable.value
  if (u) void day.reopen(u.ref)
}

onBeforeUnmount(() => {
  clearTimeout(toastTimer)
  clearTimeout(undoTimer)
})
</script>

<template>
  <div class="notices">
    <ReminderNotice />
    <div v-if="day.alert.value" class="n alert" role="alert">
      <span>{{ day.alert.value }}</span>
      <button class="x" type="button" aria-label="Dismiss" @click="day.alert.value = null">✕</button>
    </div>
    <div v-if="day.undoable.value" class="n" role="status">
      <span>✓ <b>{{ day.undoable.value.text }}</b> done</span>
      <button class="u" type="button" @click="undo">Undo</button>
    </div>
    <div v-if="toast" class="n" role="status">{{ toast }}</div>
  </div>
</template>

<style scoped>
.notices {
  position: absolute;
  left: 50%;
  top: 76px;
  transform: translateX(-50%);
  z-index: 9;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: max-content;
  max-width: calc(100% - 24px);
  pointer-events: none;
}
.n {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px 6px 12px;
  border-radius: 8px;
  background: var(--ink);
  color: var(--bg);
  font-size: 12px;
  pointer-events: auto;
}
.n:not(:has(button)) {
  padding-right: 12px;
}
.alert {
  background: var(--caution);
  color: #1d2026;
}
.u,
.x {
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, currentColor 16%, transparent);
  color: inherit;
  font: inherit;
  padding: 2px 8px;
  cursor: pointer;
}
.u {
  font-weight: 600;
}
@media (pointer: coarse) {
  .u,
  .x {
    padding: 6px 12px;
  }
}
</style>
