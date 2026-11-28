<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { useBoardStore } from '../state/boardStore'

/**
 * The round "+" for whatever is on your mind: one line, Enter, and it is on
 * the Inbox board, whichever board is open. It stays open for the next note.
 * `TODO:` and a trailing `?` work as in the bar.
 */

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ toggle: [] }>()

const store = useBoardStore()
const text = ref('')
const note = ref<string | null>(null)
const failed = ref(false)
const busy = ref(false)
const input = ref<HTMLInputElement>()

watch(
  () => props.open,
  (open) => {
    if (!open) return
    note.value = null
    void nextTick(() => input.value?.focus())
  },
)

async function submit() {
  if (!text.value.trim() || busy.value) return
  busy.value = true
  try {
    await store.capture(text.value)
    note.value = `In the Inbox · ${store.inboxCount.value}`
    failed.value = false
    text.value = ''
  } catch (e) {
    note.value = e instanceof Error ? e.message : String(e)
    failed.value = true
  } finally {
    busy.value = false
    input.value?.focus()
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  emit('toggle')
}
</script>

<template>
  <button
    class="fab"
    type="button"
    :class="{ on: open }"
    :disabled="store.loadState.value !== 'ready'"
    title="Quick note to the Inbox (Alt+N)"
    aria-label="Quick note to the Inbox"
    @click="emit('toggle')"
  >
    +
  </button>
  <form v-if="open" class="pop box" @submit.prevent="submit" @keydown="onKey" @pointerdown.stop @wheel.stop>
    <input ref="input" v-model="text" placeholder="What’s on your mind?" maxlength="500" enterkeyhint="done" />
    <div class="row">
      <span class="hint" :class="{ bad: failed }">{{ note ?? 'Goes to the Inbox · ↵ to add · esc' }}</span>
      <button type="submit" class="btn primary" :disabled="busy || !text.trim()">Add</button>
    </div>
  </form>
</template>

<style scoped>
.fab {
  position: absolute;
  right: 16px;
  bottom: calc(80px + env(safe-area-inset-bottom, 0px));
  z-index: 6;
  width: 44px;
  height: 44px;
  border: 1px solid var(--line);
  border-radius: 50%;
  background: var(--surface);
  box-shadow: var(--shadow);
  color: var(--accent);
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
}
.fab.on,
.fab:hover:not(:disabled) {
  border-color: var(--accent);
}
.fab:disabled {
  color: var(--muted);
  cursor: default;
}
.pop {
  position: absolute;
  right: 16px;
  bottom: calc(132px + env(safe-area-inset-bottom, 0px));
  z-index: 6;
  width: min(360px, calc(100vw - 32px));
  padding: 10px;
  display: grid;
  gap: 8px;
}
.pop input {
  font: inherit;
  font-size: 15px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  color: var(--ink);
}
.pop input:focus {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.hint {
  flex: 1;
  font-size: 11.5px;
  color: var(--muted);
}
.hint.bad {
  color: var(--negative);
}
</style>
