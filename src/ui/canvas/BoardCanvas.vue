<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Board, CrossLinkType, NoteId, NoteRef, RelationId, Tone } from '../../domain'
import { DEFAULT_LAYOUT, edgeGeometry, type Bounds, type Point, type Size } from '../../layout'
import { useCanvasGestures } from './gestures'
import GhostCard from './GhostCard.vue'
import NoteCard from './NoteCard.vue'
import type { CameraControls } from './useCamera'

const props = defineProps<{
  board: Board
  positions: Record<string, Point>
  sizes: Record<string, Size>
  roots: Set<NoteId>
  /** Each parent's children, left to right, as laid out. */
  children: Record<string, string[]>
  /** The board's inbox: the box its unlinked notes sit in, below the graph. */
  inbox: { box: Bounds; count: number; title: string } | null
  /** Notes on other boards that notes here link to, by layout id. */
  ghosts: { id: string; text: string; boardName: string; far: NoteRef }[]
  /** Cross-board links, between a note here and a ghost. `noteId` is the note here. */
  crossEdges: { id: string; from: string; to: string; noteId: NoteId; type: CrossLinkType }[]
  fresh: Set<string>
  highlighted: Set<NoteId>
  unsaved: Set<NoteId>
  selectedNote: NoteId | null
  selectedRelation: RelationId | null
  cam: CameraControls
}>()

const emit = defineEmits<{
  openNote: [id: NoteId, armDelete: boolean]
  openRelation: [id: RelationId]
  openGhost: [far: NoteRef]
  reorder: [id: NoteId, beside: NoteId, after: boolean]
  backToBar: []
  backgroundDown: []
}>()

const TONES: Tone[] = ['positive', 'negative', 'caution', 'neutral']

const edges = computed(() => {
  const size = (id: string) => props.sizes[id] ?? DEFAULT_LAYOUT.defaultSize
  const geometry = (from: string, to: string) => {
    const a = props.positions[from]
    const b = props.positions[to]
    return a && b ? edgeGeometry({ at: a, size: size(from) }, { at: b, size: size(to) }, DEFAULT_LAYOUT.rowGap) : null
  }
  const own = props.board.relations.flatMap((r) => {
    const type = props.board.relationTypes.find((t) => t.id === r.typeId)
    const geo = geometry(r.from, r.to)
    return type && geo ? [{ id: r.id, type, geo, cross: null as NoteId | null }] : []
  })
  const cross = props.crossEdges.flatMap((e) => {
    const geo = geometry(e.from, e.to)
    return geo ? [{ id: e.id, type: e.type, geo, cross: e.noteId as NoteId | null }] : []
  })
  return [...own, ...cross]
})

/** A cross-board link opens its note here; a relation opens the relation editor. */
function openEdge(e: { id: string; cross: NoteId | null }) {
  if (e.cross) emit('openNote', e.cross, false)
  else emit('openRelation', e.id)
}

/** The SVG covers every node with some margin; its content is shifted so world (0,0) stays at (0,0). */
const svgBox = computed(() => {
  const pts = Object.values(props.positions)
  const pad = 300
  const minX = Math.min(0, ...pts.map((p) => p.x)) - pad
  const minY = Math.min(0, ...pts.map((p) => p.y)) - pad
  const maxX = Math.max(0, ...pts.map((p) => p.x)) + pad
  const maxY = Math.max(0, ...pts.map((p) => p.y)) + pad
  return { minX, minY, width: maxX - minX, height: maxY - minY }
})

const worldStyle = computed(() => {
  const c = props.cam.camera.value
  return { transform: `translate(${c.x}px, ${c.y}px) scale(${c.s})` }
})

/* ---------- pan and zoom ---------- */
const frame = ref<HTMLElement>()
/* ---------- moving a note among its siblings ---------- */
/** `at` is where the note's centre is while it moves: the pointer, plus where on the note it was grabbed. */
const moving = ref<{ id: NoteId; at: Point; grab: Point } | null>(null)

/** The note's siblings that are notes here (ghosts stay put), left to right, itself included. */
const siblingsOf = (id: NoteId) =>
  (Object.values(props.children).find((kids) => kids.includes(id)) ?? []).filter((k) => props.board.notes.some((n) => n.id === k))

const toWorld = (p: Point): Point => {
  const c = props.cam.camera.value
  return { x: (p.x - c.x) / c.s, y: (p.y - c.y) / c.s }
}

/** Where the moving note would land: before `beside`, or after it when `after`, and the gap to mark. */
const slot = computed(() => {
  if (!moving.value) return null
  const { id, at } = moving.value
  const siblings = siblingsOf(id)
  const others = siblings.filter((k) => k !== id)
  const next = others.findIndex((k) => props.positions[k]!.x > at.x)
  const beside = others[next === -1 ? others.length - 1 : next]!
  const after = next === -1
  const order = next === -1 ? [...others, id] : [...others.slice(0, next), id, ...others.slice(next)]
  const edge = (k: string, side: 1 | -1) => props.positions[k]!.x + (side * (props.sizes[k] ?? DEFAULT_LAYOUT.defaultSize).width) / 2
  const gap = DEFAULT_LAYOUT.siblingGap / 2
  const x =
    next === -1 ? edge(others.at(-1)!, 1) + gap : next === 0 ? edge(others[0]!, -1) - gap : (edge(others[next - 1]!, 1) + edge(others[next]!, -1)) / 2
  const row = props.positions[beside]!
  const height = (props.sizes[beside] ?? DEFAULT_LAYOUT.defaultSize).height
  return { beside, after, changed: order.some((k, i) => k !== siblings[i]), mark: { x, y: row.y - height / 2, height } }
})

const gestures = useCanvasGestures(frame, props.cam, () => emit('backgroundDown'), {
  movable: (id) => siblingsOf(id).length > 1,
  move(id, at) {
    const p = toWorld(at)
    const centre = props.positions[id]!
    const grab = moving.value?.grab ?? { x: centre.x - p.x, y: centre.y - p.y }
    moving.value = { id, at: { x: p.x + grab.x, y: p.y + grab.y }, grab }
  },
  drop(id) {
    const s = slot.value
    moving.value = null
    if (s?.changed) emit('reorder', id, s.beside, s.after)
  },
  cancel: () => (moving.value = null),
})
const dragging = gestures.dragging

let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (!entry) return
    props.cam.viewport.value = { width: entry.contentRect.width, height: entry.contentRect.height }
  })
  observer.observe(frame.value!)
})
onBeforeUnmount(() => observer?.disconnect())

/* ---------- focus ---------- */
function focusNote(id?: NoteId) {
  const sel = id ? `[data-note="${CSS.escape(id)}"]` : '.note'
  frame.value?.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true })
}
defineExpose({ focusNote })

function onLabelKey(e: KeyboardEvent, id: RelationId) {
  if (e.key === 'Enter') emit('openRelation', id)
  else if (e.key === 'Escape' || e.key === '/') emit('backToBar')
  else return
  e.preventDefault()
}
</script>

<template>
  <div
    ref="frame"
    class="frame"
    :class="{ dragging }"
    @pointerdown="gestures.onPointerDown"
    @pointermove="gestures.onPointerMove"
    @pointerup="gestures.onPointerUp"
    @pointercancel="gestures.onPointerUp"
    @click.capture="gestures.onClickCapture"
    @wheel.prevent="gestures.onWheel"
  >
    <div class="world" :style="worldStyle">
      <div
        v-if="inbox"
        class="inbox-box"
        :style="{
          left: `${inbox.box.minX}px`,
          top: `${inbox.box.minY}px`,
          width: `${inbox.box.maxX - inbox.box.minX}px`,
          height: `${inbox.box.maxY - inbox.box.minY}px`,
        }"
      >
        <span>{{ inbox.title }} · {{ inbox.count }}</span>
        <span class="sub">not linked yet</span>
      </div>
      <svg
        class="edges"
        :style="{ left: `${svgBox.minX}px`, top: `${svgBox.minY}px` }"
        :width="svgBox.width"
        :height="svgBox.height"
      >
        <defs>
          <marker
            v-for="tone in TONES"
            :id="`arrow-${tone}`"
            :key="tone"
            :class="`tone-${tone}`"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="8"
            markerHeight="8"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0,0 L10,5 L0,10 z" class="arrow" />
          </marker>
        </defs>
        <g :transform="`translate(${-svgBox.minX}, ${-svgBox.minY})`">
          <g v-for="e in edges" :key="e.id" :class="[`tone-${e.type.tone}`, { selected: e.id === selectedRelation, cross: e.cross }]">
            <path
              class="line"
              :d="e.geo.d"
              :marker-end="`url(#arrow-${e.type.tone})`"
              :stroke-dasharray="e.type.plain ? '4 4' : undefined"
            />
            <path class="hit" :d="e.geo.d" @click.stop="openEdge(e)" />
          </g>
        </g>
      </svg>

      <template v-for="e in edges" :key="e.id">
        <div
          v-if="!e.type.plain"
          class="label edge-label"
          :class="[`tone-${e.type.tone}`, { fresh: fresh.has(e.id), selected: e.id === selectedRelation }]"
          :style="{ left: `${e.geo.label.x}px`, top: `${e.geo.label.y}px` }"
          :data-relation="e.id"
          tabindex="0"
          @click.stop="openEdge(e)"
          @keydown="e.cross ? $event.key === 'Enter' && openEdge(e) : onLabelKey($event, e.id)"
        >
          <span>{{ e.type.canonical }}</span>
        </div>
      </template>

      <template v-for="g in ghosts" :key="g.id">
        <GhostCard
          v-if="positions[g.id]"
          :text="g.text"
          :board-name="g.boardName"
          :at="positions[g.id]!"
          :size="sizes[g.id] ?? DEFAULT_LAYOUT.defaultSize"
          @open="emit('openGhost', g.far)"
        />
      </template>
      <template v-for="n in board.notes" :key="n.id">
        <NoteCard
          v-if="positions[n.id]"
          :class="{ moving: moving?.id === n.id }"
          :note="n"
          :at="moving?.id === n.id ? moving.at : positions[n.id]!"
          :size="sizes[n.id] ?? DEFAULT_LAYOUT.defaultSize"
          :root="roots.has(n.id)"
          :fresh="fresh.has(n.id)"
          :highlighted="highlighted.has(n.id)"
          :unsaved="unsaved.has(n.id)"
          :selected="selectedNote === n.id"
          @open="(arm) => emit('openNote', n.id, arm)"
          @back-to-bar="emit('backToBar')"
        />
      </template>
      <div
        v-if="slot?.changed"
        class="drop-mark"
        :style="{ left: `${slot.mark.x}px`, top: `${slot.mark.y}px`, height: `${slot.mark.height}px` }"
      />
    </div>
  </div>
</template>

<style scoped>
.frame {
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.frame.dragging {
  cursor: grabbing;
}
.moving {
  z-index: 2;
  opacity: 0.85;
  cursor: grabbing;
  filter: drop-shadow(0 6px 14px rgb(0 0 0 / 0.18));
}
.drop-mark {
  position: absolute;
  z-index: 3;
  width: 3px;
  margin-left: -1.5px;
  border-radius: 2px;
  background: var(--accent);
  pointer-events: none;
}
.world {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
}
.inbox-box {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 9px 14px;
  border: 1px dashed var(--line);
  border-radius: 14px;
  background: color-mix(in srgb, var(--surface) 45%, transparent);
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  pointer-events: none;
}
.inbox-box .sub {
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
  opacity: 0.8;
}
.edges {
  position: absolute;
  overflow: visible;
  pointer-events: none;
}
.line {
  fill: none;
  stroke: var(--tone);
  stroke-width: 1.6;
}
.selected .line {
  stroke-width: 2.6;
}
.arrow {
  fill: var(--tone);
}
.cross .line {
  stroke-dasharray: 2 5;
  stroke-linecap: round;
}
.hit {
  fill: none;
  stroke: transparent;
  stroke-width: 14;
  pointer-events: stroke;
  cursor: pointer;
}
.label {
  position: absolute;
  transform: translate(-50%, -50%);
  border-radius: 9px;
  background: var(--bg);
  color: var(--tone);
  white-space: nowrap;
  cursor: pointer;
  outline: none;
}
.label:hover,
.label:focus-visible,
.label.selected {
  outline: 1px solid currentColor;
}
.label span {
  display: inline-block;
}
.label.fresh span {
  animation: pop-in 0.5s ease-out;
}
</style>
