<script setup lang="ts">
import { computed } from 'vue'
import { formatDuration, formatSpan, type Block, type PlanItem } from '../../domain'
import type { ItemState } from '../state/dayStore'

/** A planned todo on the timeline, drawn like a todo note. Drag it to move, drag its bottom edge to resize. */

const props = defineProps<{
  item: PlanItem
  block: Block
  state: ItemState
  boardName?: string
  estimate?: number
  dragging: boolean
  running: boolean
  /** Minutes tracked so far, earlier days included. */
  tracked: number
}>()
const emit = defineEmits<{
  grab: [e: PointerEvent, mode: 'move' | 'resize']
  start: []
  stop: []
  done: []
  unplan: []
  remove: []
  show: []
}>()

/** Under this many minutes a block has room for one line only: ⏱ moves up and the board name goes. */
const SHORT_MINUTES = 30
const short = computed(() => props.block.minutes < SHORT_MINUTES)

const meta = computed(() => {
  const parts = [formatSpan(props.block.start, props.block.minutes)]
  if (props.boardName && !short.value) parts.push(props.boardName)
  if (props.estimate && props.estimate !== props.block.minutes) parts.push(`~${formatDuration(props.estimate)}`)
  return parts.join(' · ')
})
const trackedText = computed(() => (props.running || props.tracked > 0 ? `⏱ ${formatDuration(props.tracked)}` : ''))
</script>

<template>
  <div
    class="blk"
    :class="[state, { dragging, running }]"
    :title="`${item.text} · ${meta}${short && boardName ? ` · ${boardName}` : ''}${trackedText ? ` · ${trackedText}` : ''}`"
    @pointerdown="emit('grab', $event, 'move')"
  >
    <div class="head">
      <span class="bt">{{ state === 'done' ? '✓ ' : '' }}{{ item.text }}</span>
      <!-- A short block has one line: its time and ⏱ sit beside the title instead of on a second line. -->
      <template v-if="short">
        <span v-if="state === 'deleted'" class="tag up">deleted</span>
        <template v-else>
          <button class="lnk up" type="button" title="Show on the canvas" @pointerdown.stop @click="emit('show')">{{ meta }}</button>
          <span v-if="trackedText" class="tr up">{{ trackedText }}</span>
        </template>
      </template>
      <span class="acts" @pointerdown.stop>
        <template v-if="state === 'open'">
          <button v-if="running" class="ic" type="button" title="Stop" aria-label="Stop" @click="emit('stop')">■</button>
          <button v-else class="ic" type="button" title="Start" aria-label="Start" @click="emit('start')">▶</button>
          <button class="ic" type="button" title="Done" :aria-label="`Done: ${item.text}`" @click="emit('done')">✓</button>
        </template>
        <button v-if="state === 'deleted'" class="ic" type="button" title="Remove from today" @click="emit('remove')">✕</button>
        <button v-else class="ic" type="button" title="Unplan (back to the backlog)" @click="emit('unplan')">↩</button>
      </span>
    </div>
    <div v-if="!short" class="bm">
      <span v-if="state === 'deleted'" class="tag">note deleted</span>
      <template v-else>
        <span v-if="trackedText" class="tr">{{ trackedText }}</span>
        <button class="lnk" type="button" title="Show on the canvas" @pointerdown.stop @click="emit('show')">{{ meta }}</button>
      </template>
    </div>
    <div v-if="state !== 'deleted'" class="grip" title="Drag to resize" @pointerdown.stop="emit('grab', $event, 'resize')"></div>
  </div>
</template>

<style scoped>
.blk {
  position: absolute;
  box-sizing: border-box;
  min-height: 18px;
  padding: 2px 6px 0 8px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--todo);
  border-radius: 6px;
  background: var(--surface);
  overflow: hidden;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  font-size: 12px;
  line-height: 1.3;
  z-index: 1;
}
.blk:hover {
  border-color: color-mix(in srgb, var(--todo) 60%, var(--line));
  border-left-color: var(--todo);
}
.blk.dragging {
  z-index: 3;
  cursor: grabbing;
  box-shadow: var(--shadow);
  border-color: var(--accent);
  border-left-color: var(--accent);
}
.blk.running {
  border-left-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
}
.blk.running .acts {
  opacity: 1;
}
.tr {
  margin-right: 6px;
  color: var(--accent);
}
.up {
  flex: none;
  margin: 0;
  font: 10.5px var(--mono);
  line-height: 18px;
  white-space: nowrap;
}
/* The time gives way first, then the title; ⏱ and the buttons always stay. */
.lnk.up {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--muted);
}
.blk.done {
  border-left-color: var(--positive);
  opacity: 0.6;
}
.blk.done .bt,
.blk.deleted .bt {
  text-decoration: line-through;
  color: var(--muted);
}
.blk.deleted {
  border-left-color: var(--negative);
  border-style: dashed;
}
.head {
  /* Above the resize grip, so ✓ and ↩ stay tappable on short blocks. */
  position: relative;
  z-index: 2;
  display: flex;
  gap: 4px;
  align-items: flex-start;
}
.bt {
  flex: 1;
  min-width: 2.5em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.acts {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s;
}
.blk:hover .acts,
.blk:focus-within .acts {
  opacity: 1;
}
@media (hover: none) {
  .acts {
    opacity: 1;
  }
}
.ic {
  width: 20px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.ic:hover {
  color: var(--ink);
  border-color: var(--muted);
}
.bm {
  font: 10.5px var(--mono);
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lnk {
  all: unset;
  cursor: pointer;
}
.lnk:hover {
  color: var(--accent);
}
.tag {
  color: var(--negative);
}
.grip {
  position: absolute;
  z-index: 1;
  left: 0;
  right: 0;
  bottom: 0;
  height: 8px;
  /* Never more than the bottom part of a short block. */
  max-height: 30%;
  cursor: ns-resize;
  touch-action: none;
}
.grip::after {
  content: '';
  position: absolute;
  left: 50%;
  bottom: 2px;
  width: 18px;
  height: 3px;
  margin-left: -9px;
  border-radius: 2px;
  background: var(--line);
  opacity: 0;
}
.blk:hover .grip::after {
  opacity: 1;
}
@media (pointer: coarse) {
  /* Tall enough for a finger to hit the head or the grip. */
  .blk {
    min-height: 28px;
  }
  .grip {
    height: 14px;
  }
  .grip::after {
    opacity: 1;
  }
}
</style>
