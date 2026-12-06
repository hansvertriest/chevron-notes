<script setup lang="ts">
import { computed } from 'vue'
import {
  formatClock,
  formatDuration,
  formatSpan,
  minuteOfDay,
  nextItem,
  unplannedItems,
  type PlanItem,
  type TodoRef,
} from '../../domain'
import { useDayStore } from '../state/dayStore'
import { weekdayOf } from './dates'

/**
 * The Day view on a phone: one column. What's next, the planned blocks in
 * time order, today's unplanned todos, then the backlog folded away. Dragging
 * is awkward on a phone, so planning is +slot (or `@time` in the bar, M3).
 */

const props = defineProps<{ now: Date }>()
const emit = defineEmits<{ show: [ref: TodoRef] }>()

const day = useDayStore()

const items = computed(() => day.plan.value?.items ?? [])
const planned = computed(() => items.value.filter((i) => i.block).sort((a, b) => a.block!.start - b.block!.start))
const unplanned = computed(() => (day.plan.value ? unplannedItems(day.plan.value) : []))
const backlogCount = computed(() => day.backlog.value.reduce((n, g) => n + g.entries.length, 0))
const nowMinute = computed(() => minuteOfDay(props.now))

const next = computed(() =>
  day.plan.value ? nextItem(day.plan.value, nowMinute.value, (i) => day.itemState(i) === 'open') : undefined,
)
/** Whether a block is going on right now. */
const current = (i: PlanItem) => !!i.block && i.block.start <= nowMinute.value && nowMinute.value < i.block.start + i.block.minutes

/** ` · ⏱ 25m` once time is tracked on it (earlier days included). */
function tracked(i: PlanItem) {
  const m = day.trackedMinutes(i, props.now)
  return m > 0 || day.isRunning(i) ? ` · ⏱ ${formatDuration(m)}` : ''
}

function sub(i: PlanItem) {
  const est = day.estimateOf(i.ref)
  return [est ? `~${formatDuration(est)}` : '', day.boardNameOf(i.ref) ?? ''].filter(Boolean).join(' · ')
}
</script>

<template>
  <div class="ag">
    <div v-if="next" class="next" :class="{ live: current(next) }">
      <div class="nl">{{ current(next) ? 'Now' : 'Up next' }}</div>
      <div class="nt">{{ next.text }}</div>
      <div class="nm">
        {{ next.block ? formatSpan(next.block.start, next.block.minutes) : 'not planned' }}
        <template v-if="sub(next)"> · {{ sub(next) }}</template>
      </div>
    </div>

    <div v-if="!items.length && !backlogCount" class="empty">
      <b>Nothing planned</b>
      <p>Type <code>TODO: …</code> in the bar.</p>
    </div>

    <div
      v-for="i in planned"
      :key="i.id"
      class="ar"
      :class="[day.itemState(i), { on: current(i), running: day.isRunning(i) }]"
    >
      <span class="tm">{{ formatClock(i.block!.start) }}</span>
      <button class="txt" type="button" @click="emit('show', i.ref)">
        {{ i.text }}
        <span class="sub">{{ day.itemState(i) === 'deleted' ? 'note deleted' : `${formatDuration(i.block!.minutes)} · ${day.boardNameOf(i.ref) ?? ''}${tracked(i)}` }}</span>
      </button>
      <template v-if="day.itemState(i) === 'open'">
        <button v-if="day.isRunning(i)" class="btn s" type="button" title="Stop" aria-label="Stop" @click="day.stop()">■</button>
        <button v-else class="btn s" type="button" title="Start" aria-label="Start" @click="day.start(i.ref)">▶</button>
        <button class="btn s" type="button" title="Done" :aria-label="`Done: ${i.text}`" @click="day.markDone(i.ref)">✓</button>
        <button class="btn s" type="button" title="Unplan" @click="day.unplan(i.id)">↩</button>
      </template>
      <button v-else-if="day.itemState(i) === 'deleted'" class="btn s" type="button" @click="day.remove(i.id)">Remove</button>
      <span v-else class="ok">✓</span>
    </div>

    <template v-if="unplanned.length">
      <div class="gh">Unplanned · {{ unplanned.length }}</div>
      <div v-for="i in unplanned" :key="i.id" class="ar" :class="[day.itemState(i), { running: day.isRunning(i) }]">
        <span class="tm">—</span>
        <button class="txt" type="button" @click="emit('show', i.ref)">
          {{ i.text }}
          <span class="sub">
            <span v-if="i.carriedFrom" class="car">from {{ weekdayOf(i.carriedFrom) }}</span>
            {{ day.itemState(i) === 'deleted' ? 'note deleted' : sub(i) + tracked(i) }}
          </span>
        </button>
        <template v-if="day.itemState(i) === 'open'">
          <button v-if="day.isRunning(i)" class="btn s" type="button" title="Stop" aria-label="Stop" @click="day.stop()">■</button>
          <button v-else class="btn s" type="button" title="Start" aria-label="Start" @click="day.start(i.ref)">▶</button>
          <button class="btn s" type="button" title="Done" :aria-label="`Done: ${i.text}`" @click="day.markDone(i.ref)">✓</button>
          <button class="btn s" type="button" title="Plan in the next free slot" @click="day.planNext(i.ref)">+slot</button>
          <button class="btn s" type="button" title="Take off today (back to the backlog)" aria-label="Take off today" @click="day.remove(i.id)">✕</button>
        </template>
        <button v-else-if="day.itemState(i) === 'deleted'" class="btn s" type="button" @click="day.remove(i.id)">Remove</button>
        <span v-else class="ok">✓</span>
      </div>
    </template>

    <details v-if="backlogCount" class="bl">
      <summary>Backlog · {{ backlogCount }}</summary>
      <template v-for="g in day.backlog.value" :key="g.boardId">
        <div class="gh">{{ g.boardName }}</div>
        <div v-for="e in g.entries" :key="e.ref.noteId" class="ar">
          <button class="txt" type="button" @click="emit('show', e.ref)">
            {{ e.text }}
            <span v-if="e.estimate" class="sub">~{{ formatDuration(e.estimate) }}</span>
          </button>
          <button class="btn s" type="button" title="Start (adds it to today)" aria-label="Start" @click="day.start(e.ref)">▶</button>
          <button class="btn s" type="button" title="Add to today" @click="day.addToday(e.ref)">+ today</button>
          <button class="btn s" type="button" title="Plan in the next free slot" @click="day.planNext(e.ref)">+slot</button>
        </div>
      </template>
    </details>
  </div>
</template>

<style scoped>
.ag {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  /* Room at the top for the now pill, which floats over the agenda. */
  padding: 50px 10px calc(120px + env(safe-area-inset-bottom, 0px));
}
.next {
  margin: 4px 0 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}
.next.live {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
}
.nl {
  font-size: 10.5px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.nt {
  margin: 2px 0;
  font-weight: 600;
}
.nm {
  font: 11px var(--mono);
  color: var(--muted);
}
.ar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 4px;
  border-bottom: 1px solid var(--line);
}
.ar.on {
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.ar.running {
  border-radius: 6px;
  box-shadow: inset 3px 0 0 var(--accent);
}
.ar.done .txt,
.ar.deleted .txt {
  text-decoration: line-through;
  color: var(--muted);
}
.tm {
  flex: none;
  width: 40px;
  font: 11px var(--mono);
  color: var(--muted);
}
.txt {
  all: unset;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
  font-size: 13px;
  cursor: pointer;
}
.sub {
  font-size: 11px;
  color: var(--muted);
}
.car {
  margin-right: 4px;
  color: var(--caution);
}
.ok {
  color: var(--positive);
  padding: 0 8px;
}
.btn.s {
  flex: none;
  padding: 6px 9px;
  font-size: 11.5px;
}
.gh {
  margin: 14px 0 2px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.bl {
  margin-top: 16px;
}
.bl summary {
  padding: 8px 0;
  font-weight: 600;
  cursor: pointer;
}
.empty {
  padding: 30px 10px;
  text-align: center;
  color: var(--muted);
}
.empty p {
  margin: 6px 0 0;
}
</style>
