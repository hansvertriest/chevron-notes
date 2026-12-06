<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { formatClock, formatDuration, minuteOfDay, summary, type ItemSummary, type LocalDate, type TodoRef } from '../../domain'
import { useDayStore } from '../state/dayStore'
import { dayTitle, weekdayOf } from './dates'
import EstimateBars from './EstimateBars.vue'

/**
 * The end-of-day review, in place of the timeline (`/wrap` or Review): what
 * got done, estimate against actual per todo and for the day, the unfinished
 * todos with their carry toggle, and closing the day. ‹ › go through earlier
 * days, which are read-only.
 */

const props = defineProps<{ now: Date }>()
const emit = defineEmits<{ close: []; show: [ref: TodoRef] }>()

const day = useDayStore()
const error = ref<string | null>(null)

onMounted(() => void day.openReview())

const shown = computed(() => day.reviewPlan.value)
const readOnly = computed(() => day.reviewReadOnly.value)
const sum = computed(() =>
  shown.value ? summary(shown.value, props.now.toISOString(), day.reviewEstimateOf, day.reviewGone) : null,
)

const done = computed(() => sum.value?.items.filter((s) => s.item.doneAt) ?? [])
const unfinished = computed(() => sum.value?.items.filter((s) => !s.item.doneAt) ?? [])
const gone = (s: ItemSummary) => day.reviewGone(s.item)
const carried = computed(() => unfinished.value.filter((s) => s.item.carry && !gone(s)).length)

/** Minutes the full width of a bar stands for, the same for every row. */
const scale = computed(() =>
  Math.max(30, ...(sum.value?.items.map((s) => Math.max(s.estimate ?? 0, s.today + s.prior)) ?? [])),
)
const totalScale = computed(() => Math.max(1, sum.value ? Math.max(sum.value.estimated, sum.value.trackedAgainstEstimate) : 1))

const isToday = computed(() => !readOnly.value)
const wrappedAt = computed(() => (shown.value?.wrappedAt ? formatClock(minuteOfDay(new Date(shown.value.wrappedAt))) : null))

async function go(date: LocalDate | null) {
  if (!date) return
  error.value = await day.viewDay(date)
}

const reopening = ref<string | null>(null)
async function reopen(s: ItemSummary) {
  reopening.value = s.item.id
  error.value = await day.reopen(s.item.ref)
  reopening.value = null
}

function meta(s: ItemSummary) {
  const parts: string[] = []
  const board = day.boardNameOf(s.item.ref)
  if (board) parts.push(board)
  if (s.item.carriedFrom) parts.push(`from ${weekdayOf(s.item.carriedFrom)}`)
  if (s.item.doneAt) parts.push(`done ${formatClock(minuteOfDay(new Date(s.item.doneAt)))}`)
  return parts.join(' · ')
}
</script>

<template>
  <div class="review" role="region" aria-label="End-of-day review" @keydown.esc="emit('close')">
    <div class="inner">
      <header class="head">
        <button class="btn nav" type="button" :disabled="!day.reviewNav.value.prev" aria-label="Previous day" @click="go(day.reviewNav.value.prev)">‹</button>
        <h2>{{ shown ? dayTitle(shown.date) : 'Review' }}</h2>
        <button class="btn nav" type="button" :disabled="!day.reviewNav.value.next" aria-label="Next day" @click="go(day.reviewNav.value.next)">›</button>
        <span v-if="readOnly" class="tag">read-only</span>
        <span v-if="wrappedAt" class="tag ok">closed {{ wrappedAt }}</span>
      </header>

      <p v-if="error" class="err" role="alert">{{ error }}</p>

      <template v-if="sum">
        <section class="tiles" aria-label="The day in numbers">
          <div class="tile">
            <small>Done</small>
            <b>{{ sum.done }}<span class="of">/{{ sum.total }}</span></b>
          </div>
          <div class="tile">
            <small>Tracked</small>
            <b>{{ formatDuration(sum.tracked) }}</b>
            <span v-if="sum.prior" class="sub">+{{ formatDuration(sum.prior) }} on earlier days</span>
          </div>
          <div class="tile">
            <small>Planned</small>
            <b>{{ formatDuration(sum.planned) }}</b>
          </div>
          <div class="tile wide">
            <small>Estimate against actual</small>
            <EstimateBars
              v-if="sum.estimated"
              total
              :estimate="sum.estimated"
              :today="sum.trackedAgainstEstimate"
              :prior="0"
              :scale="totalScale"
            />
            <span v-else class="sub">No todo had an estimate.</span>
          </div>
        </section>

        <p v-if="!sum.items.length" class="empty">Nothing was on this day.</p>

        <section v-if="done.length" class="list">
          <h3>Done · {{ done.length }}</h3>
          <div v-for="s in done" :key="s.item.id" class="row">
            <div class="what">
              <button class="t link" type="button" :disabled="gone(s)" @click="emit('show', s.item.ref)">✓ {{ s.item.text }}</button>
              <span class="meta">{{ meta(s) }}</span>
            </div>
            <EstimateBars class="bars" :estimate="s.estimate" :today="s.today" :prior="s.prior" :scale="scale" />
            <div class="act">
              <button
                v-if="isToday && !gone(s)"
                class="btn s"
                type="button"
                :disabled="reopening === s.item.id"
                @click="reopen(s)"
              >
                Reopen
              </button>
            </div>
          </div>
        </section>

        <section v-if="unfinished.length" class="list">
          <h3>Not finished · {{ unfinished.length }}</h3>
          <p class="hint">{{ isToday ? 'Ticked todos move to tomorrow, unplanned. Unticked ones stay in the backlog.' : 'What moved to the next day.' }}</p>
          <div v-for="s in unfinished" :key="s.item.id" class="row" :class="{ gone: gone(s) }">
            <div class="what">
              <button class="t link" type="button" :disabled="gone(s)" @click="emit('show', s.item.ref)">{{ s.item.text }}</button>
              <span class="meta">
                <span v-if="gone(s)" class="tag">note deleted</span>
                {{ meta(s) }}
              </span>
            </div>
            <EstimateBars class="bars" :estimate="s.estimate" :today="s.today" :prior="s.prior" :scale="scale" />
            <div class="act">
              <span v-if="gone(s)" class="sub">not carried</span>
              <label v-else-if="isToday" class="carry">
                <input type="checkbox" :checked="s.item.carry" @change="day.setCarry(s.item.id, ($event.target as HTMLInputElement).checked)" />
                Carry
              </label>
              <span v-else class="sub">{{ s.item.carry ? 'carried' : 'not carried' }}</span>
            </div>
          </div>
        </section>

        <footer v-if="isToday" class="close">
          <template v-if="!shown!.wrappedAt">
            <button class="btn primary" type="button" @click="day.wrap()">
              {{ carried ? `Carry ${carried} and close the day` : 'Close the day' }}
            </button>
            <span class="sub">Stops the timer. The carried todos are on tomorrow’s list when it opens.</span>
          </template>
          <template v-else>
            <span class="sub">Closed at {{ wrappedAt }}.</span>
            <button class="btn s" type="button" @click="day.unwrap()">Open the day again</button>
          </template>
        </footer>

        <!--
          Where a daily journal note can plug in later: it gets the day shown
          and its summary, and can write a note once the day is closed.
        -->
        <slot name="after" :plan="shown" :summary="sum" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.review {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}
.inner {
  max-width: 760px;
  margin: 0 auto;
  padding: 18px 20px 120px;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}
.head h2 {
  margin: 0;
  font-size: 17px;
  min-width: 110px;
  text-align: center;
}
.btn.nav {
  min-width: 34px;
  min-height: 34px;
  font-size: 16px;
}
.tag {
  padding: 1px 7px;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--muted);
}
.tag.ok {
  border-color: var(--positive);
}
.err {
  color: var(--negative);
  font-size: 12px;
}
.tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 2.4fr);
  gap: 10px;
  margin-bottom: 18px;
}
.tile {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}
.tile small {
  font-size: 11px;
  color: var(--muted);
}
.tile b {
  font-size: 20px;
  font-variant-numeric: tabular-nums;
}
.of {
  color: var(--muted);
  font-weight: 400;
}
.sub {
  font-size: 11px;
  color: var(--muted);
}
.empty {
  color: var(--muted);
  text-align: center;
  margin-top: 40px;
}
.list {
  margin-bottom: 18px;
}
.list h3 {
  margin: 0 0 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.hint {
  margin: 0 0 6px;
  font-size: 11.5px;
  color: var(--muted);
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1.4fr) 92px;
  align-items: center;
  gap: 14px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}
.what {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.t {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  font-size: 13px;
}
.link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--ink);
  cursor: pointer;
}
.link:hover:not(:disabled) {
  text-decoration: underline;
}
.link:disabled {
  cursor: default;
}
.row.gone .t {
  text-decoration: line-through;
  color: var(--muted);
}
.meta {
  font-size: 11px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.act {
  display: flex;
  justify-content: flex-end;
}
.carry {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  font-size: 12.5px;
  cursor: pointer;
}
.carry input {
  width: 18px;
  height: 18px;
  accent-color: var(--accent);
}
.btn.s {
  padding: 2px 9px;
  font-size: 11.5px;
}
.close {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 10px;
}
.btn.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--surface);
  font-weight: 600;
}

/* Touch (the iPad too): buttons and toggles big enough for a finger. */
@media (pointer: coarse) {
  .btn.s {
    min-height: 36px;
    padding: 4px 12px;
  }
  .carry {
    min-height: 40px;
  }
  .carry input {
    width: 22px;
    height: 22px;
  }
}

/* Tablet: the day-total tile gets its own row. */
@media (max-width: 899px) {
  .tiles {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .tile.wide {
    grid-column: 1 / -1;
  }
}

/* Phone: two tiles a row; each todo stacks its bar under its text, the toggle beside it. */
@media (max-width: 639px) {
  .inner {
    /* Room at the top for the now pill, which floats over the review. */
    padding: 44px 12px 140px;
  }
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tile:nth-child(3) {
    grid-column: 1 / -1;
  }
  .row {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'what act' 'bars bars';
    gap: 6px 10px;
  }
  .what {
    grid-area: what;
  }
  .bars {
    grid-area: bars;
  }
  .act {
    grid-area: act;
  }
  .btn.s {
    min-height: 36px;
    padding: 4px 12px;
  }
  .btn.primary {
    width: 100%;
    min-height: 44px;
  }
}
</style>
