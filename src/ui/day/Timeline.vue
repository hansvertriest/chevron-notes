<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { formatClock, formatSpan, minuteOfDay, type Block, type PlanItem, type TodoRef } from '../../domain'
import { useDayStore } from '../state/dayStore'
import { lanes, minuteToY, timelineRange, yToMinute } from './dragPlan'
import TimelineBlock from './TimelineBlock.vue'
import { usePlanDrag } from './usePlanDrag'

/** Today from 07:00 to 20:00 (more when a block lies outside), with the planned blocks and a line at now. */

const props = defineProps<{ now: Date; pxPerMinute: number }>()
const emit = defineEmits<{ show: [ref: TodoRef] }>()

const day = useDayStore()
const drag = usePlanDrag()
const scroller = ref<HTMLElement>()
const inner = ref<HTMLElement>()

const planned = computed(() => (day.plan.value?.items ?? []).filter((i): i is PlanItem & { block: Block } => !!i.block))

/** Where each block is drawn: its own place, or the drop target while it is dragged. */
const placed = computed(() =>
  planned.value.map((i) => {
    const t = drag.state.target
    const moving = drag.isDragging(i.id) && t?.kind === 'timeline'
    return { item: i, id: i.id, block: moving ? { start: t.start, minutes: t.minutes } : i.block }
  }),
)

/** The preview of a backlog card over the timeline. */
const preview = computed(() => {
  const p = drag.state.payload
  const t = drag.state.target
  return p?.kind === 'todo' && t?.kind === 'timeline' ? { ...t, text: p.text } : null
})

/** Grows to fit every block, and now, so working late still shows the now-line. */
const range = computed(() =>
  timelineRange([...planned.value.map((i) => i.block), { start: minuteOfDay(props.now), minutes: 1 }]),
)
const ppm = computed(() => props.pxPerMinute)
const y = (m: number) => minuteToY(m, range.value, ppm.value)

const hours = computed(() => {
  const out: number[] = []
  for (let m = range.value.start; m < range.value.end; m += 15) out.push(m)
  return out
})

const laneOf = computed(() => lanes(placed.value))
const nowMinute = computed(() => minuteOfDay(props.now))
const nowShown = computed(() => nowMinute.value >= range.value.start && nowMinute.value <= range.value.end)

function boxStyle(id: string, b: Block) {
  const l = laneOf.value.get(id) ?? { lane: 0, lanes: 1 }
  const w = 100 / l.lanes
  return {
    top: `${y(b.start)}px`,
    height: `${Math.max(b.minutes * ppm.value - 2, 18)}px`,
    left: `calc(52px + (100% - 58px) * ${(l.lane * w) / 100})`,
    width: `calc((100% - 58px) * ${w / 100} - 3px)`,
  }
}

function minuteAt(clientY: number) {
  const r = inner.value!.getBoundingClientRect()
  return yToMinute(clientY - r.top, range.value, ppm.value)
}

function grab(e: PointerEvent, item: PlanItem & { block: Block }, mode: 'move' | 'resize') {
  if (day.itemState(item) === 'deleted') return
  if (mode === 'resize') return drag.begin(e, { kind: 'resize', itemId: item.id, start: item.block.start }, true)
  drag.begin(e, {
    kind: 'move',
    itemId: item.id,
    text: item.text,
    minutes: item.block.minutes,
    grabMinutes: minuteAt(e.clientY) - item.block.start,
  })
}

/** Shows the hour before now, or the first block, when the view opens. */
function scrollToNow() {
  const el = scroller.value
  if (!el) return
  const first = planned.value.map((i) => i.block.start).sort((a, b) => a - b)[0]
  const focus = nowShown.value ? nowMinute.value - 60 : (first ?? range.value.start)
  el.scrollTop = Math.max(0, y(focus))
}

onMounted(() => {
  drag.setTimeline({ el: scroller.value!, range: () => range.value, minuteAt })
  void nextTick(scrollToNow)
})
onBeforeUnmount(() => drag.setTimeline(null))

defineExpose({ scrollToNow })
</script>

<template>
  <div ref="scroller" class="tlw" :class="{ over: drag.state.target?.kind === 'timeline' }">
    <div ref="inner" class="tl" :style="{ height: `${(range.end - range.start) * ppm}px` }">
      <div
        v-for="m in hours"
        :key="m"
        class="slot"
        :class="{ hr: m % 60 === 0 }"
        :style="{ top: `${y(m)}px`, height: `${15 * ppm}px` }"
      >
        <span v-if="m % 60 === 0">{{ formatClock(m) }}</span>
      </div>
      <div v-if="nowShown" class="nowln" :style="{ top: `${y(nowMinute)}px` }">
        <span>{{ formatClock(nowMinute) }}</span>
      </div>
      <TimelineBlock
        v-for="p in placed"
        :key="p.id"
        :style="boxStyle(p.id, p.block)"
        :item="p.item"
        :block="p.block"
        :state="day.itemState(p.item)"
        :board-name="day.boardNameOf(p.item.ref)"
        :estimate="day.estimateOf(p.item.ref)"
        :dragging="drag.isDragging(p.id)"
        :running="day.isRunning(p.item)"
        :tracked="day.trackedMinutes(p.item, now)"
        @grab="(e, mode) => grab(e, p.item, mode)"
        @start="day.start(p.item.ref)"
        @stop="day.stop()"
        @done="day.markDone(p.item.ref)"
        @unplan="day.unplan(p.id)"
        @remove="day.remove(p.id)"
        @show="emit('show', p.item.ref)"
      />
      <div v-if="preview" class="ghost" :style="boxStyle('', preview)">
        <span class="bt">{{ preview.text }}</span>
        <span class="bm">{{ formatSpan(preview.start, preview.minutes) }}</span>
      </div>
      <p v-if="!planned.length && !preview" class="empty" :style="{ top: `${y(nowShown ? nowMinute : 9 * 60) + 12}px` }">
        Drag a todo here to plan it.
      </p>
    </div>
  </div>
</template>

<style scoped>
.tlw {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
.tl {
  position: relative;
  margin: 10px 8px 0 0;
  /* Room for the command bar under the last hour. */
  margin-bottom: calc(130px + env(safe-area-inset-bottom, 0px));
}
.slot {
  position: absolute;
  left: 44px;
  right: 0;
  border-top: 1px dashed color-mix(in srgb, var(--line) 45%, transparent);
}
.slot.hr {
  border-top: 1px solid var(--line);
}
.slot span {
  position: absolute;
  left: -44px;
  top: -7px;
  width: 38px;
  text-align: right;
  font: 10.5px var(--mono);
  color: var(--muted);
}
.nowln {
  position: absolute;
  left: 44px;
  right: 0;
  border-top: 2px solid var(--negative);
  z-index: 2;
  pointer-events: none;
}
.nowln span {
  position: absolute;
  left: -46px;
  top: -9px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--bg);
  font: 600 10.5px var(--mono);
  color: var(--negative);
}
.ghost {
  position: absolute;
  z-index: 3;
  display: flex;
  flex-direction: column;
  padding: 2px 6px 0 8px;
  border: 1px dashed var(--accent);
  border-left: 3px solid var(--accent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 14%, var(--surface));
  font-size: 12px;
  pointer-events: none;
  overflow: hidden;
}
.ghost .bt {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ghost .bm {
  font: 10.5px var(--mono);
  color: var(--muted);
}
.empty {
  position: absolute;
  left: 60px;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  pointer-events: none;
}
</style>
