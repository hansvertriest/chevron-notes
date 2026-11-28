<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

/**
 * An etch-a-sketch to doodle on in the corner while waiting. Alt+G opens it,
 * arrows or WASD draw, Shift moves without drawing, C clears, Esc goes back to
 * the bar. The oldest lines fade out as new ones are drawn.
 */

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ toggle: [] }>()

type Point = { x: number; y: number }

const COLS = 40
const ROWS = 26
const STEP = 6
const KEPT = 600
const KEYS: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  KeyW: { x: 0, y: -1 },
  KeyS: { x: 0, y: 1 },
  KeyA: { x: -1, y: 0 },
  KeyD: { x: 1, y: 0 },
}

const panel = ref<HTMLElement>()
const pen = ref<Point>({ x: COLS / 2, y: ROWS / 2 })
const lines = ref<{ from: Point; to: Point }[]>([])

watch(
  () => props.open,
  (open) => open && void nextTick(() => panel.value?.focus()),
)

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    return emit('toggle')
  }
  if (e.code === 'KeyC') {
    lines.value = []
    return
  }
  const d = KEYS[e.code]
  if (!d) return
  e.preventDefault()
  const from = pen.value
  const to = { x: Math.min(COLS, Math.max(0, from.x + d.x)), y: Math.min(ROWS, Math.max(0, from.y + d.y)) }
  pen.value = to
  if (!e.shiftKey && (to.x !== from.x || to.y !== from.y)) lines.value = [...lines.value, { from, to }].slice(-KEPT)
}

</script>

<template>
  <button class="toggle" type="button" :class="{ on: open }" title="Sketch (Alt+G)" @click="emit('toggle')">◌</button>
  <div v-if="open" ref="panel" class="panel" tabindex="0" @keydown="onKey">
    <svg :width="COLS * STEP + 8" :height="ROWS * STEP + 8">
      <g transform="translate(4 4)">
        <line
          v-for="(l, i) in lines"
          :key="i"
          :x1="l.from.x * STEP"
          :y1="l.from.y * STEP"
          :x2="l.to.x * STEP"
          :y2="l.to.y * STEP"
          :style="{ opacity: 0.15 + (0.85 * (i + KEPT - lines.length)) / KEPT }"
        />
        <circle class="pen" :cx="pen.x * STEP" :cy="pen.y * STEP" r="2.5" />
      </g>
    </svg>
    <div class="foot">arrows draw · shift moves · c clears · esc</div>
  </div>
</template>

<style scoped>
.toggle {
  position: absolute;
  right: 10px;
  top: 32px;
  z-index: 4;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  font-size: 15px;
  cursor: pointer;
}
.toggle:hover,
.toggle.on {
  color: var(--ink);
  background: var(--surface-2);
}
.panel {
  position: absolute;
  right: 14px;
  top: 62px;
  z-index: 4;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow);
  outline: none;
}
.panel:focus {
  border-color: color-mix(in srgb, var(--accent) 50%, var(--line));
}
svg {
  display: block;
  border-radius: 6px;
  background: var(--bg);
}
line {
  stroke: var(--ink);
  stroke-width: 1.5;
  stroke-linecap: round;
}
.pen {
  fill: var(--accent);
}
.panel:not(:focus) .pen {
  opacity: 0.4;
}
.foot {
  margin-top: 6px;
  font-size: 10.5px;
  color: var(--muted);
}
</style>
