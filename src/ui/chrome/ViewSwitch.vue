<script setup lang="ts">
/** Canvas | Day, at the top of both views. Alt+D switches too. */

export type View = 'canvas' | 'day'

defineProps<{ view: View }>()
const emit = defineEmits<{ switch: [view: View] }>()
</script>

<template>
  <div class="switch" role="tablist" aria-label="View">
    <button
      v-for="v in ['canvas', 'day'] as const"
      :key="v"
      type="button"
      role="tab"
      :aria-selected="view === v"
      :class="{ on: view === v }"
      :title="`${v === 'canvas' ? 'Canvas' : 'Day'} (Alt+D)`"
      @click="emit('switch', v)"
    >
      {{ v === 'canvas' ? 'Canvas' : 'Day' }}
    </button>
  </div>
</template>

<style scoped>
.switch {
  position: absolute;
  left: 50%;
  top: 8px;
  transform: translateX(-50%);
  z-index: 8;
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface);
}
button {
  min-width: 58px;
  padding: 3px 12px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}
button.on {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent);
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
@media (pointer: coarse) {
  button {
    padding: 6px 14px;
  }
}
</style>
