<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useDayStore } from '../state/dayStore'
import { useReminders } from '../day/useReminders'

/**
 * The block-end reminder, in both views: it stays until one of its buttons
 * (or Esc) handles it. While it is up, the tab title starts with ⏰.
 */

const reminders = useReminders()
const day = useDayStore()
const busy = ref(false)

async function act(f: () => Promise<string | null>) {
  busy.value = true
  const why = await f()
  busy.value = false
  if (why) day.notice.value = why
}

const TITLE_MARK = '⏰ '
watch(
  () => !!reminders.reminder.value,
  (up) => {
    const bare = document.title.startsWith(TITLE_MARK) ? document.title.slice(TITLE_MARK.length) : document.title
    document.title = up ? TITLE_MARK + bare : bare
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (document.title.startsWith(TITLE_MARK)) document.title = document.title.slice(TITLE_MARK.length)
})
</script>

<template>
  <div v-if="reminders.reminder.value" class="rem" role="alertdialog" aria-label="Block ended">
    <span class="msg">⏰ {{ reminders.reminder.value.message }}</span>
    <span class="acts">
      <button class="ra" type="button" :disabled="busy" title="Make the block 15 minutes longer" @click="reminders.extend()">+15m</button>
      <button class="ra" type="button" :disabled="busy" @click="act(reminders.done)">✓ Done</button>
      <button class="ra" type="button" :disabled="busy" title="Stop this one and start the next" @click="act(reminders.next)">Next ▸</button>
      <button class="ra x" type="button" title="Dismiss (Esc)" @click="reminders.dismiss()">Dismiss</button>
    </span>
  </div>
</template>

<style scoped>
.rem {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 7px 8px 7px 12px;
  border: 1px solid var(--accent);
  border-radius: 10px;
  background: var(--surface);
  color: var(--ink);
  box-shadow: var(--shadow);
  font-size: 12.5px;
  pointer-events: auto;
  max-width: 100%;
}
.msg {
  min-width: 0;
  overflow-wrap: anywhere;
}
.acts {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.ra {
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  color: inherit;
  font: inherit;
  font-weight: 600;
  padding: 3px 9px;
  cursor: pointer;
}
.ra:disabled {
  opacity: 0.5;
  cursor: default;
}
.x {
  font-weight: 400;
  color: var(--muted);
}
@media (pointer: coarse) {
  .ra {
    min-height: 40px;
    padding: 6px 12px;
  }
}
</style>
