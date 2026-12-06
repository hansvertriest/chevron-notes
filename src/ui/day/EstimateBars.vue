<script setup lang="ts">
import { computed } from 'vue'
import { formatDuration } from '../../domain'

/**
 * Time tracked against the estimate, as one thin bar: earlier days' time
 * (muted) and this day's time, side by side, with a tick where the estimate
 * ends. The bar turns red past the estimate. `scale` is the minutes the full
 * width stands for, the same for every row so their lengths compare.
 */

const props = defineProps<{
  estimate: number | undefined
  today: number
  prior: number
  scale: number
  /** The day total: a thicker bar. */
  total?: boolean
}>()

const actual = computed(() => props.today + props.prior)
const over = computed(() => props.estimate !== undefined && actual.value > props.estimate)
const pct = (m: number) => `${Math.min(100, (m / Math.max(1, props.scale)) * 100)}%`

const label = computed(() => {
  const est = props.estimate !== undefined ? ` / ~${formatDuration(props.estimate)}` : ''
  return `${actual.value ? formatDuration(actual.value) : '0m'}${est}`
})
const detail = computed(() => {
  const parts = [`${formatDuration(props.today)} today`]
  if (props.prior) parts.push(`${formatDuration(props.prior)} on earlier days`)
  if (props.estimate !== undefined) {
    const diff = actual.value - props.estimate
    parts.push(
      diff > 0 ? `${formatDuration(diff)} over ~${formatDuration(props.estimate)}` : `${formatDuration(-diff)} under ~${formatDuration(props.estimate)}`,
    )
  } else parts.push('no estimate')
  return parts.join(' · ')
})
</script>

<template>
  <div class="eb" :class="{ total, over }" :title="detail" role="img" :aria-label="detail">
    <div class="track">
      <span v-if="prior" class="seg prior" :style="{ width: pct(prior) }"></span>
      <span v-if="today" class="seg today" :style="{ width: pct(today) }"></span>
      <span v-if="estimate !== undefined" class="mark" :style="{ left: pct(estimate) }"></span>
    </div>
    <span class="lbl">
      {{ label }}
      <span v-if="over" class="flag">▲ {{ formatDuration(actual - estimate!) }} over</span>
    </span>
  </div>
</template>

<style scoped>
.eb {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.track {
  position: relative;
  flex: 1;
  min-width: 60px;
  height: 8px;
  display: flex;
  gap: 2px;
  border-radius: 4px;
  background: var(--surface-2);
}
.total .track {
  height: 12px;
}
.seg {
  height: 100%;
  border-radius: 4px;
  min-width: 2px;
}
.seg.prior {
  background: var(--neutral);
  opacity: 0.55;
}
.seg.today {
  background: var(--accent);
}
.over .seg.today {
  background: var(--negative);
}
/* Where the estimate ends. */
.mark {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 2px;
  margin-left: -1px;
  border-radius: 1px;
  background: var(--ink);
}
.lbl {
  flex: none;
  min-width: 92px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  white-space: nowrap;
}
.total .lbl {
  color: var(--ink);
  font-size: 12.5px;
}
.flag {
  display: block;
  font-size: 10.5px;
  color: var(--ink);
}
.flag::first-letter {
  color: var(--negative);
}
</style>
