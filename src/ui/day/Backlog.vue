<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { DEFAULT_BLOCK_MINUTES, formatDuration, unplannedItems, type PlanItem, type TodoRef } from '../../domain'
import { useDayStore, type BacklogEntry } from '../state/dayStore'
import { weekdayOf } from './dates'
import { usePlanDrag } from './usePlanDrag'

/**
 * Left of the timeline: today's unplanned todos (carried ones first), then
 * every other open TODO grouped by board. Cards drag into the timeline; a
 * block dragged back here is unplanned.
 */

const props = defineProps<{ now: Date }>()
const emit = defineEmits<{ show: [ref: TodoRef] }>()

const day = useDayStore()
const drag = usePlanDrag()
const el = ref<HTMLElement>()

const unplanned = computed(() => (day.plan.value ? unplannedItems(day.plan.value) : []))
const openUnplanned = computed(() => unplanned.value.filter((i) => day.itemState(i) === 'open'))
const count = computed(() => openUnplanned.value.length + day.backlog.value.reduce((n, g) => n + g.entries.length, 0))
const unplanTarget = computed(() => drag.state.target?.kind === 'backlog')

const minutesOf = (ref: TodoRef) => day.estimateOf(ref) ?? DEFAULT_BLOCK_MINUTES

function grabEntry(e: PointerEvent, entry: BacklogEntry) {
  drag.begin(e, { kind: 'todo', ref: entry.ref, text: entry.text, minutes: minutesOf(entry.ref) })
}
function grabItem(e: PointerEvent, item: PlanItem) {
  if (day.itemState(item) !== 'open') return
  drag.begin(e, { kind: 'todo', ref: item.ref, text: item.text, minutes: minutesOf(item.ref) })
}

function itemMeta(item: PlanItem) {
  // ⏱ first, so it is what stays in sight on a narrow card.
  const parts: string[] = []
  const tracked = day.trackedMinutes(item, props.now)
  if (tracked > 0 || day.isRunning(item)) parts.push(`⏱ ${formatDuration(tracked)}`)
  const est = day.estimateOf(item.ref)
  if (est) parts.push(`~${formatDuration(est)}`)
  const board = day.boardNameOf(item.ref)
  if (board) parts.push(board)
  return parts.join(' · ')
}

onMounted(() => drag.setBacklog(el.value ?? null))
onBeforeUnmount(() => drag.setBacklog(null))
</script>

<template>
  <aside ref="el" class="backlog" :class="{ target: unplanTarget }">
    <div class="hd">Backlog · {{ count }}</div>

    <template v-if="unplanned.length">
      <div class="gh">Today, unplanned</div>
      <div
        v-for="i in unplanned"
        :key="i.id"
        class="card"
        :class="[day.itemState(i), { running: day.isRunning(i) }]"
        @pointerdown="grabItem($event, i)"
      >
        <div class="tx">{{ i.text }}</div>
        <div class="cm">
          <span class="meta">
            <span v-if="day.itemState(i) === 'deleted'" class="del">note deleted</span>
            <template v-else>
              <span v-if="i.carriedFrom" class="car">from {{ weekdayOf(i.carriedFrom) }}</span>
              <button class="lnk" type="button" @pointerdown.stop @click="emit('show', i.ref)">{{ itemMeta(i) || 'show' }}</button>
            </template>
          </span>
          <span class="acts" @pointerdown.stop>
            <template v-if="day.itemState(i) === 'open'">
              <button v-if="day.isRunning(i)" class="btn s" type="button" title="Stop" aria-label="Stop" @click="day.stop()">■</button>
              <button v-else class="btn s" type="button" title="Start" aria-label="Start" @click="day.start(i.ref)">▶</button>
              <button class="btn s" type="button" title="Done" :aria-label="`Done: ${i.text}`" @click="day.markDone(i.ref)">✓</button>
              <button class="btn s" type="button" title="Plan in the next free slot (the keyboard way to plan; or type @11:00 in the bar)" @click="day.planNext(i.ref)">+slot</button>
            </template>
            <button class="btn s" type="button" title="Take off today" @click="day.remove(i.id)">
              {{ day.itemState(i) === 'deleted' ? 'Remove' : '✕' }}
            </button>
          </span>
        </div>
      </div>
    </template>

    <template v-for="g in day.backlog.value" :key="g.boardId">
      <div class="gh">{{ g.boardName }}</div>
      <div v-for="e in g.entries" :key="e.ref.noteId" class="card open" @pointerdown="grabEntry($event, e)">
        <div class="tx">{{ e.text }}</div>
        <div class="cm">
          <span class="meta">
            <button class="lnk" type="button" @pointerdown.stop @click="emit('show', e.ref)">
              {{ e.estimate ? `~${formatDuration(e.estimate)}` : 'no estimate' }}
            </button>
          </span>
          <span class="acts" @pointerdown.stop>
            <button class="btn s" type="button" title="Start (adds it to today)" aria-label="Start" @click="day.start(e.ref)">▶</button>
            <button class="btn s" type="button" title="Done" :aria-label="`Done: ${e.text}`" @click="day.markDone(e.ref)">✓</button>
            <button class="btn s" type="button" title="Plan in the next free slot (the keyboard way to plan; or type @11:00 in the bar)" @click="day.planNext(e.ref)">+slot</button>
          </span>
        </div>
      </div>
    </template>

    <p v-if="!count && day.loadState.value === 'ready'" class="hint">
      No open todos. Type <code>TODO: …</code> in the bar to add one.
    </p>
    <p class="hint">Drag a card into an hour, or drag a block back here to unplan it.</p>
  </aside>
</template>

<style scoped>
.backlog {
  width: 280px;
  flex: none;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 10px 12px calc(130px + env(safe-area-inset-bottom, 0px));
  border-right: 1px solid var(--line);
  background: var(--bg);
  transition: background 0.12s;
}
.backlog.target {
  background: color-mix(in srgb, var(--accent) 10%, var(--bg));
  outline: 2px dashed var(--accent);
  outline-offset: -4px;
}
.hd {
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 4px;
}
.gh {
  margin: 12px 0 6px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.card {
  margin: 0 2px 10px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  outline: 2px solid var(--todo);
  outline-offset: 1px;
  background: var(--surface);
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  font-size: 12.5px;
}
.card.running {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}
.card.done,
.card.deleted {
  outline-color: var(--line);
  cursor: default;
}
.card.done .tx,
.card.deleted .tx {
  text-decoration: line-through;
  color: var(--muted);
}
.tx {
  overflow-wrap: anywhere;
}
.cm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--muted);
}
.meta {
  min-width: 0;
  /* Wraps rather than hiding ⏱ or the board on a narrow card. */
  overflow-wrap: anywhere;
}
.car {
  margin-right: 6px;
  color: var(--caution);
}
.del {
  color: var(--negative);
}
.lnk {
  all: unset;
  cursor: pointer;
}
.lnk:hover {
  color: var(--accent);
}
.acts {
  display: flex;
  flex: none;
  gap: 4px;
}
.btn.s {
  padding: 1px 7px;
  font-size: 11px;
}
@media (pointer: coarse) {
  .btn.s {
    padding: 4px 9px;
  }
}
.hint {
  margin: 14px 2px 0;
  font-size: 11px;
  color: var(--muted);
}
</style>
