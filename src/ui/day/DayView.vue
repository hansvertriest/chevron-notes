<script setup lang="ts">
import { computed, provide, ref, watch } from 'vue'
import { formatDuration, formatSpan, itemById, itemByRef, type TodoRef } from '../../domain'
import { useDayStore } from '../state/dayStore'
import { useClock } from '../state/useClock'
import { useMediaQuery } from '../viewport'
import Agenda from './Agenda.vue'
import Backlog from './Backlog.vue'
import { dayTitle, weekdayOf } from './dates'
import Review from './Review.vue'
import { useReminders } from './useReminders'
import Timeline from './Timeline.vue'
import { createPlanDrag, PLAN_DRAG, useDragHost, type DragPayload, type DropTarget } from './usePlanDrag'

/**
 * The Day view: the backlog on the left and today's timeline on the right.
 * Under 900px wide the backlog is a drawer over the timeline; under 640px
 * the view is a single agenda column instead. The end-of-day review
 * (`/wrap` or Review) takes the place of the timeline and the backlog.
 */

defineProps<{ review: boolean }>()
const emit = defineEmits<{ show: [ref: TodoRef]; review: [open: boolean] }>()

const day = useDayStore()
const now = useClock()
const tablet = useMediaQuery('(max-width: 899px)')
const phone = useMediaQuery('(max-width: 639px)')
const drawerOpen = ref(false)
const reminders = useReminders()

async function toggleNotify() {
  const why = await reminders.setNotify(!reminders.notifyOn.value)
  if (why) day.notice.value = why
}

/** A todo dragged out of the drawer onto the timeline: the drawer slides away so it doesn't cover it. */
const drawerAway = ref(false)

/** What the last drop did, for screen readers. */
const announcement = ref('')

function onDrop(p: DragPayload, t: NonNullable<DropTarget>) {
  if (p.kind === 'todo') drawerOpen.value = false
  const text = p.kind === 'resize' ? (day.plan.value && itemById(day.plan.value, p.itemId)?.text) ?? 'Block' : p.text
  if (t.kind === 'backlog') {
    if (p.kind === 'move') {
      day.unplan(p.itemId)
      announcement.value = `${text}: back to the backlog`
    }
    return
  }
  if (p.kind === 'todo') day.planAt(p.ref, t.start)
  else if (p.kind === 'move') day.move(p.itemId, t.start)
  else day.resize(p.itemId, t.minutes)
  const plan = day.plan.value
  const planned = plan && (p.kind === 'todo' ? itemByRef(plan, p.ref) : itemById(plan, p.itemId))?.block
  if (planned) announcement.value = `${text}: planned ${formatSpan(planned.start, planned.minutes)}`
}

const root = ref<HTMLElement | null>(null)
const drag = createPlanDrag(onDrop)
provide(PLAN_DRAG, drag)
useDragHost(drag, root)

watch(
  () => drag.state.target?.kind,
  (kind) => {
    if (kind === 'timeline' && drag.state.payload?.kind === 'todo' && tablet.value && drawerOpen.value) drawerAway.value = true
  },
)
watch(
  () => drag.state.payload,
  (p) => {
    if (!p) drawerAway.value = false
  },
)

/** The card under the finger or mouse while it isn't over the timeline. */
const ghost = computed(() => {
  const p = drag.state.payload
  if (!p || p.kind === 'resize' || drag.state.target?.kind === 'timeline') return null
  return { text: p.text, x: drag.state.x, y: drag.state.y }
})

/** On a phone only the weekday, so the Review button fits beside the Canvas/Day tabs. */
const title = computed(() => (day.plan.value ? (phone.value ? weekdayOf : dayTitle)(day.plan.value.date) : 'Today'))

const summary = computed(() => {
  const items = day.plan.value?.items ?? []
  const planned = items.filter((i) => i.block)
  const minutes = planned.reduce((n, i) => n + i.block!.minutes, 0)
  const done = items.filter((i) => day.itemState(i) === 'done').length
  const parts = [`${planned.length} planned`]
  if (minutes) parts.push(formatDuration(minutes))
  if (done) parts.push(`${done} done`)
  return parts.join(' · ')
})
</script>

<template>
  <section ref="root" class="day" :class="{ dragging: !!drag.state.payload }">
    <header class="top" :class="{ phone }">
      <button
        v-if="tablet && !phone"
        class="btn drawer-toggle"
        type="button"
        :class="{ on: drawerOpen }"
        :aria-expanded="drawerOpen"
        @click="drawerOpen = !drawerOpen"
      >
        ☰ Backlog
      </button>
      <div class="title">
        <b>{{ title }}</b>
        <span v-if="!phone" class="sum">{{ summary }}</span>
      </div>
      <button
        class="btn review-toggle"
        type="button"
        :class="{ on: review }"
        :aria-pressed="review"
        title="End-of-day review (/wrap). Esc goes back to the plan."
        @click="emit('review', !review)"
      >
        {{ review ? '← Plan' : 'Review' }}
      </button>
      <span class="sp"></span>
      <!-- Only where the browser can notify: never on the iPad over LAN HTTP, where the in-app notice is the reminder. -->
      <button
        v-if="reminders.notifySupported"
        class="btn notify"
        type="button"
        :class="{ on: reminders.notifyOn.value }"
        :aria-pressed="reminders.notifyOn.value"
        :title="reminders.notifyOn.value ? 'Notify me when a block ends, also while this tab is hidden: on' : 'Notify me when a block ends, also while this tab is hidden'"
        :aria-label="'Notify me when a block ends'"
        @click="toggleNotify"
      >
        {{ reminders.notifyOn.value ? '🔔' : '🔕' }}
      </button>
      <span v-if="day.saveState.value === 'failed'" class="bad">
        Not saved
        <button class="btn s" type="button" @click="day.retrySave">Retry</button>
      </span>
      <span v-else class="status">{{ day.saveState.value === 'saving' ? 'Saving…' : 'Saved' }}</span>
    </header>

    <div v-if="day.loadState.value === 'loading' || day.loadState.value === 'idle'" class="msg">Loading today…</div>
    <div v-else-if="day.loadState.value !== 'ready'" class="msg bad">
      {{ day.loadState.value === 'offline' ? 'The notes server isn’t running.' : 'Today couldn’t be read.' }}
      <span class="hint">{{ day.loadError.value }}</span>
      <button class="btn" type="button" @click="day.load">Try again</button>
    </div>

    <Review v-else-if="review" :now="now" @close="emit('review', false)" @show="emit('show', $event)" />
    <Agenda v-else-if="phone" :now="now" @show="emit('show', $event)" />
    <div v-else class="body" :class="{ tablet, open: drawerOpen }">
      <Backlog v-show="!tablet || drawerOpen" class="side" :now="now" :class="{ away: drawerAway }" @show="emit('show', $event)" />
      <Timeline :now="now" :px-per-minute="1.5" @show="emit('show', $event)" />
    </div>

    <div v-if="ghost" class="ghost" :style="{ left: `${ghost.x}px`, top: `${ghost.y}px` }">{{ ghost.text }}</div>
    <div class="sr" aria-live="polite">{{ announcement }}</div>
  </section>
</template>

<style scoped>
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.day {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}
.day.dragging {
  cursor: grabbing;
  user-select: none;
  -webkit-user-select: none;
}
.top {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  /* Leaves the middle to the view switch, and room for the Review button. */
  max-width: calc(50% - 170px);
}
.title b {
  font-size: 14px;
  white-space: nowrap;
}
.sum {
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Tablet: the Backlog button sits left of the title too, so the title gives up its width. */
@media (min-width: 640px) and (max-width: 899px) {
  .title {
    max-width: calc(50% - 260px);
  }
}
.top.phone {
  padding-left: 10px;
}
.top.phone .title {
  max-width: none;
}
.sp {
  flex: 1;
}
.status {
  font-size: 11.5px;
  color: var(--muted);
}
.bad {
  color: var(--negative);
  font-size: 11.5px;
}
.btn.s {
  padding: 1px 7px;
  font-size: 11px;
}
.review-toggle {
  min-height: 30px;
}
.notify {
  min-width: 30px;
  min-height: 30px;
  padding: 2px 6px;
}
.drawer-toggle.on,
.review-toggle.on,
.notify.on {
  border-color: var(--accent);
  color: var(--accent);
}
.body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}
.body.tablet .side {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  z-index: 4;
  box-shadow: var(--shadow);
  transition: transform 0.15s ease-out;
}
/* Moved off screen rather than hidden, so the card being dragged stays in the page. */
.body.tablet .side.away {
  transform: translateX(-100%);
  pointer-events: none;
}
.msg {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 18vh;
  color: var(--muted);
}
.msg .hint {
  font-size: 11px;
}
.ghost {
  position: fixed;
  z-index: 20;
  max-width: 220px;
  padding: 5px 9px;
  border: 1px solid var(--accent);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: var(--shadow);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transform: translate(-30%, -50%) rotate(-2deg);
  pointer-events: none;
}
</style>
