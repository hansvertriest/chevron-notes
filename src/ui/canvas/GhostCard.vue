<script setup lang="ts">
import type { Point, Size } from '../../layout'

/**
 * A note from another board that a note here links to: faded, dashed, with
 * its board's name above it. Tapping it opens that board at the note.
 */
defineProps<{ text: string; boardName: string; at: Point; size: Size }>()
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <div
    class="ghost"
    :style="{
      transform: `translate(${at.x - size.width / 2}px, ${at.y - size.height / 2}px)`,
      width: `${size.width}px`,
      height: `${size.height}px`,
    }"
    :title="`${text} · on ${boardName}`"
    tabindex="0"
    @click.stop="emit('open')"
    @keydown.enter.prevent="emit('open')"
  >
    <span class="board">↗ {{ boardName }}</span>
    <span class="inner note-box">{{ text }}</span>
  </div>
</template>

<style scoped>
.ghost {
  position: absolute;
  left: 0;
  top: 0;
  cursor: pointer;
  outline: none;
}
.inner {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  max-width: none;
  border-style: dashed;
  background: color-mix(in srgb, var(--surface) 55%, transparent);
  color: var(--muted);
}
.ghost:hover .inner,
.ghost:focus-visible .inner {
  border-color: var(--accent);
  color: var(--ink);
}
.board {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 3px);
  transform: translateX(-50%);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--accent);
}
</style>
