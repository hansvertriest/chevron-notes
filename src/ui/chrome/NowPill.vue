<script setup lang="ts">
import { computed } from 'vue'
import { actualMinutes, formatDuration, formatElapsed, runningMinutes, type TodoRef } from '../../domain'
import { useDayStore } from '../state/dayStore'
import { useClock } from '../state/useClock'

/**
 * The running todo, at the top of both views: its timer, ■ stop, ✓ done and
 * ▶▶ next. Tapping its text shows the note. With nothing running it offers
 * the next todo with ▶. After three hours on one session it gently asks
 * whether that is still what is going on.
 */

defineProps<{
  /** In the Day view on wider screens the pill sits in the header row, right of the switch, clear of the timeline. */
  inHeader?: boolean
}>()
const emit = defineEmits<{ show: [ref: TodoRef] }>()

/** A timer still running after this long gets a "still on it?" hint. */
const LONG_SESSION_MINUTES = 3 * 60

const day = useDayStore()
// Seconds only matter while a timer runs.
const now = useClock(() => (day.running.value ? 1000 : 60_000))

const running = computed(() => day.running.value)
const next = computed(() => day.upNext.value)
const nowIso = computed(() => now.value.toISOString())

const elapsed = computed(() => {
  const s = running.value?.sessions.find((x) => x.end === null)
  return s ? formatElapsed(now.value.getTime() - Date.parse(s.start)) : ''
})
const long = computed(() => !!day.plan.value && runningMinutes(day.plan.value, nowIso.value) >= LONG_SESSION_MINUTES)
/** Today's total and the earlier days', for the tooltip. */
const total = computed(() => {
  const r = running.value
  if (!r) return ''
  const today = actualMinutes(r, nowIso.value)
  return `${formatDuration(today)} today${r.priorMinutes ? ` · ${formatDuration(r.priorMinutes)} before` : ''}`
})
/** What a screen reader hears for the whole pill. */
const label = computed(() =>
  running.value ? `Timer: ${running.value.text}` : next.value ? `Timer: next is ${next.value.text}` : 'Timer',
)
</script>

<template>
  <div v-if="day.loadState.value === 'ready' && (running || next)" class="pill" :class="{ on: !!running, head: inHeader }" role="group" :aria-label="label">
    <template v-if="running">
      <button class="txt" type="button" :title="`Show the note · ${total}`" @click="emit('show', running.ref)">
        <span class="dot" aria-hidden="true"></span>
        <span class="t">{{ running.text }}</span>
        <span class="el">{{ elapsed }}</span>
      </button>
      <span v-if="long" class="long" :title="`The timer has run for ${elapsed}`">still on this?</span>
      <button class="ic" type="button" title="Stop (/stop)" aria-label="Stop" @click="day.stop()">■</button>
      <button class="ic ok" type="button" title="Done (✓)" :aria-label="`Done: ${running.text}`" @click="day.finish(running.ref)">✓</button>
      <button
        v-if="next"
        class="ic"
        type="button"
        :title="`Next: ${next.text} (/next)`"
        aria-label="Next"
        @click="day.startNext()"
      >
        ▶▶
      </button>
    </template>
    <template v-else-if="next">
      <span class="lbl">next</span>
      <button class="txt" type="button" title="Show the note" @click="emit('show', next.ref)">
        <span class="t">{{ next.text }}</span>
      </button>
      <button class="ic go" type="button" :title="`Start ${next.text} (/now)`" aria-label="Start" @click="day.start(next.ref)">▶</button>
    </template>
  </div>
</template>

<style scoped>
.pill {
  position: absolute;
  left: 50%;
  top: 40px;
  transform: translateX(-50%);
  z-index: 8;
  display: flex;
  align-items: center;
  gap: 2px;
  max-width: min(460px, calc(100% - 24px));
  padding: 2px 3px 2px 4px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  box-shadow: var(--shadow);
  font-size: 12px;
}
.pill.on {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--line));
}
.txt {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 3px 6px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink);
  font: inherit;
  cursor: pointer;
}
.txt:hover {
  background: var(--surface-2);
}
.t {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.el {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--accent);
}
.dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  animation: pulse 2s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.35;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dot {
    animation: none;
  }
}
.lbl {
  padding-left: 6px;
  color: var(--muted);
  font-size: 11px;
}
.long {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--caution) 18%, transparent);
  color: var(--caution);
  font-size: 11px;
  white-space: nowrap;
}
.ic {
  flex: none;
  min-width: 26px;
  height: 24px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.ic:hover {
  background: var(--surface-2);
  color: var(--ink);
}
.ic.ok:hover {
  color: var(--positive);
}
.ic.go {
  color: var(--accent);
}
.ic:focus-visible,
.txt:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
/* Day view: in the header row, between the Canvas/Day switch and the save status. */
@media (min-width: 641px) {
  .pill.head {
    top: 6px;
    left: calc(50% + 68px);
    transform: none;
    /* Leaves room on the right for 🔔 and the save status. */
    max-width: calc(50% - 200px);
  }
}
@media (min-width: 641px) and (pointer: coarse) {
  .pill.head {
    top: 3px;
  }
}
/* Phones: clear of the label and sketch buttons on the right. */
@media (max-width: 640px) {
  .pill {
    max-width: calc(100% - 96px);
  }
}
@media (pointer: coarse) {
  .ic {
    min-width: 36px;
    height: 32px;
  }
}
</style>
