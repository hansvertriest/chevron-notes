<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { isInbox, looseNotes, type ChainResult, type NoteId, type NoteRef, type RelationId, type TodoRef } from '../domain'
import { boundsOf, clusterRoots, DEFAULT_LAYOUT, edgeGeometry, layoutClusters, layoutInbox, type Point, type Size } from '../layout'
import type { BoardRepository, DayRepository } from '../storage'
import CommandBar from './bar/CommandBar.vue'
import BoardCanvas from './canvas/BoardCanvas.vue'
import { measureLabel, measureNote } from './canvas/measure'
import { useCamera } from './canvas/useCamera'
import BoardOverlay from './chrome/BoardOverlay.vue'
import BoardSwitcher from './chrome/BoardSwitcher.vue'
import DayNotices from './chrome/DayNotices.vue'
import LabelOverview from './chrome/LabelOverview.vue'
import NowPill from './chrome/NowPill.vue'
import SaveStatus from './chrome/SaveStatus.vue'
import SaveToast from './chrome/SaveToast.vue'
import ToneLegend from './chrome/ToneLegend.vue'
import ViewSwitch, { type View } from './chrome/ViewSwitch.vue'
import DayView from './day/DayView.vue'
import Sketch from './chrome/Sketch.vue'
import QuickCapture from './chrome/QuickCapture.vue'
import NoteEditor from './edit/NoteEditor.vue'
import RelationEditor from './edit/RelationEditor.vue'
import { useAnimatedPositions } from './motion/useAnimatedPositions'
import { createBarActions } from './state/barActions'
import { BOARD_STORE, createBoardStore } from './state/boardStore'
import { createDayStore, DAY_STORE } from './state/dayStore'
import { createTodoActions } from './state/todoActions'
import { createReminders, REMINDERS, runReminders } from './day/useReminders'
import { onDateChange, useClock } from './state/useClock'
import { hasFinePointer } from './viewport'

const props = defineProps<{ repository: BoardRepository; dayRepository: DayRepository }>()

const store = createBoardStore(props.repository)
provide(BOARD_STORE, store)
const todoActions = createTodoActions(store, props.repository)
const dayStore = createDayStore(props.dayRepository, store, todoActions)
store.onMove(dayStore.notesMoved)
provide(DAY_STORE, dayStore)
const barActions = createBarActions(store, dayStore, todoActions)
const reminders = createReminders(dayStore)
provide(REMINDERS, reminders)
runReminders(reminders)
const board = store.board

/* ---------- layout and camera ---------- */
// Notes without a relation are the board's inbox: laid out in a box below the graph.
const loose = computed(() => new Set(looseNotes(board.value, store.links.value).map((n) => n.id)))

// A note on another board that a note here links to is drawn here as a ghost,
// once per far note, joined to the graph by the cross-board link.
const ghostId = (far: NoteRef) => `ghost:${far.boardId}:${far.noteId}`
const ghosts = computed(() => {
  const seen = new Map<string, { id: string; text: string; boardName: string; far: NoteRef }>()
  for (const c of store.crossLinks.value) {
    const id = ghostId(c.far)
    if (!seen.has(id)) seen.set(id, { id, text: c.text ?? (c.loaded ? '(deleted note)' : '…'), boardName: c.boardName, far: c.far })
  }
  return [...seen.values()]
})
const crossEdges = computed(() =>
  store.crossLinks.value.map((c) => {
    const ghost = ghostId(c.far)
    return { id: c.link.id, from: c.fromHere ? c.noteId : ghost, to: c.fromHere ? ghost : c.noteId, noteId: c.noteId, type: c.link.type }
  }),
)

const graph = computed(() => ({
  nodes: [...board.value.notes.filter((n) => !loose.value.has(n.id)).map((n) => n.id), ...ghosts.value.map((g) => g.id)],
  edges: [
    ...board.value.relations.map((r) => {
      const type = board.value.relationTypes.find((t) => t.id === r.typeId)
      // Plain links have no label; the layout keeps room for every other label.
      return { from: r.from, to: r.to, labelWidth: type && !type.plain ? measureLabel(type.canonical) : 0 }
    }),
    ...crossEdges.value.map((e) => ({ from: e.from, to: e.to, labelWidth: e.type.plain ? 0 : measureLabel(e.type.canonical) })),
  ],
}))
// Roots are bold, and bold text is wider, so they are known before measuring.
const sizes = computed(() => {
  const roots = clusterRoots(graph.value)
  return Object.fromEntries([
    ...board.value.notes.map((n) => [n.id, measureNote(n.text, roots.has(n.id))]),
    ...ghosts.value.map((g) => [g.id, measureNote(g.text, false)]),
  ])
})
const sizeOf = (id: NoteId): Size => sizes.value[id] ?? DEFAULT_LAYOUT.defaultSize
const layout = computed(() => layoutClusters({ ...graph.value, sizes: sizes.value }))
const inbox = computed(() => {
  const g = layout.value.positions
  const graphBounds = boundsOf(Object.keys(g).map((id) => ({ at: g[id]!, size: sizeOf(id) })))
  return layoutInbox([...loose.value], sizes.value, graphBounds)
})
const target = computed(() => ({ ...layout.value.positions, ...inbox.value?.positions }))
const shown = useAnimatedPositions(target)
const cam = useCamera()

function boundsFor(ids: readonly NoteId[]) {
  return boundsOf(ids.flatMap((id) => (target.value[id] ? [{ at: target.value[id], size: sizeOf(id) }] : [])))
}

// Fit the whole board once it has loaded and the canvas has a size, and again
// each time another board opens.
let fitted: string | null = null
watch(
  [store.loadState, () => cam.viewport.value.width, () => board.value.id],
  ([state, width, id]) => {
    if (fitted === id || state !== 'ready' || !width) return
    fitted = id
    const b = boundsFor(board.value.notes.map((n) => n.id))
    cam.set(b ? cam.fitting(b) : { x: 0, y: 0, s: 1 })
  },
)

/* ---------- which board and view: kept in the URL, as #<board id> or #<board id>/day ---------- */
/** Board ids never contain `/` (and it would be encoded), so `/day` is unambiguous. */
function parseHash(): { id: string | null; view: View } {
  const raw = location.hash.slice(1)
  const day = raw.endsWith('/day')
  return { id: decodeURIComponent(day ? raw.slice(0, -4) : raw) || null, view: day ? 'day' : 'canvas' }
}
const idFromHash = () => parseHash().id

const view = ref<View>(parseHash().view)

watch([() => board.value.id, store.loadState, view], ([id, state, v]) => {
  if (state !== 'ready') return
  const hash = `#${encodeURIComponent(id)}${v === 'day' ? '/day' : ''}`
  if (location.hash !== hash) history.replaceState(null, '', hash)
})

async function onHashChange() {
  const { id, view: v } = parseHash()
  switchView(v)
  if (id && id !== board.value.id && (await store.open(id))) onSwitched()
}

/* ---------- Canvas | Day ---------- */
function switchView(v: View) {
  if (view.value === v) return
  view.value = v
  reviewOpen.value = false
  editing.value = null
  corner.value = null
}

// Today is loaded (and created, with carry-over) at start, for the now pill.
// The Day view reads the Todos board, so the bar can preview standalone todos against it.
watch(
  view,
  (v) => {
    if (v !== 'day') return
    void barActions.loadTodosBoard()
  },
  { immediate: true },
)

// Past midnight with the app still open, in either view: today is a new day
// (yesterday is saved first, then carried over, and a running timer goes on).
const clock = useClock()
onDateChange(clock, () => void dayStore.refresh())

/** `/today` and `/wrap` from the bar. */
const reviewOpen = ref(false)
function openScreen(screen: 'day' | 'review') {
  switchView('day')
  reviewOpen.value = screen === 'review'
}

/** Another device may have changed today: refetch when the app comes back into view. */
function onReturn() {
  if (document.visibilityState !== 'visible') return
  if (dayStore.loadState.value !== 'idle') void dayStore.refresh()
  // The Todos board may have changed elsewhere: the bar's preview reads it again.
  if (view.value === 'day') void barActions.loadTodosBoard()
}

/** From the Day view to the todo's note on its board. */
async function showTodo(ref: TodoRef) {
  switchView('canvas')
  if (ref.boardId !== board.value.id) {
    if (!(await store.open(ref.boardId))) return
    onSwitched()
  }
  await nextTick()
  if (board.value.notes.some((n) => n.id === ref.noteId)) showNote(ref.noteId)
}

/** Opens the board a ghost is on, at its note. */
async function openGhost(far: NoteRef) {
  editing.value = null
  if (!(await store.open(far.boardId))) return
  onSwitched()
  fitted = far.boardId
  await nextTick()
  const p = target.value[far.noteId]
  if (p) cam.set(cam.centring(p))
  highlighted.value = new Set([far.noteId])
  window.setTimeout(() => (highlighted.value = new Set()), 2000)
}

/** Another board is open: nothing marked or edited carries over. */
function onSwitched() {
  editing.value = null
  fresh.value = new Set()
  highlighted.value = new Set()
  peeked.value = null
  if (hasFinePointer()) bar.value?.focus()
}

/* ---------- what the canvas marks ---------- */
const fresh = shallowRef(new Set<string>())
const highlighted = shallowRef(new Set<NoteId>())
const peeked = ref<NoteId | null>(null)
const marked = computed(() => (peeked.value ? new Set([...highlighted.value, peeked.value]) : highlighted.value))

let freshTimer = 0
function onSubmitted(r: ChainResult) {
  fresh.value = new Set([...r.createdNoteIds, ...r.createdRelationIds])
  clearTimeout(freshTimer)
  freshTimer = window.setTimeout(() => (fresh.value = new Set()), 2600)
  const b = boundsFor(r.chainNoteIds)
  if (b) cam.animateTo(cam.fitting(b))
}

let peekTimer = 0
function onPeek(id: NoteId | null) {
  peeked.value = id
  clearTimeout(peekTimer)
  if (!id) return
  peekTimer = window.setTimeout(() => {
    const p = target.value[id]
    if (p) cam.animateTo(cam.centring(p), 420)
  }, 140)
}

/* ---------- editing ---------- */
type Editing = { kind: 'note'; id: NoteId; armDelete: boolean } | { kind: 'relation'; id: RelationId } | null
const editing = shallowRef<Editing>(null)
const bar = ref<InstanceType<typeof CommandBar>>()
const canvas = ref<InstanceType<typeof BoardCanvas>>()

function openNote(id: NoteId, armDelete: boolean) {
  editing.value = { kind: 'note', id, armDelete }
}
function openRelation(id: RelationId) {
  editing.value = { kind: 'relation', id }
}
function closeEditor() {
  editing.value = null
}
function focusBar() {
  editing.value = null
  bar.value?.focus()
}
function closeNoteEditor(id: NoteId, deleted: boolean) {
  editing.value = null
  if (deleted) bar.value?.focus()
  else void nextTick(() => canvas.value?.focusNote(id))
}

const editorAnchor = computed<Point | null>(() => {
  const e = editing.value
  if (!e) return null
  if (e.kind === 'note') {
    const p = shown.value[e.id]
    return p ? cam.toScreen(p) : null
  }
  const r = board.value.relations.find((x) => x.id === e.id)
  const a = r && shown.value[r.from]
  const b = r && shown.value[r.to]
  return a && b && r
    ? cam.toScreen(edgeGeometry({ at: a, size: sizeOf(r.from) }, { at: b, size: sizeOf(r.to) }).label)
    : null
})

/* ---------- inboxes ---------- */
const capturing = ref(false)

/** From a note in the inbox: start a chain from it in the bar. */
function linkFrom(text: string) {
  editing.value = null
  bar.value?.startFrom(text)
}

function showInbox() {
  const b = inbox.value?.box
  if (b) cam.animateTo(cam.fitting(b))
}

/* ---------- corner panels ---------- */
type Corner = 'sketch' | 'labels'
const corner = ref<Corner | null>(null)
const CORNER_KEYS: Record<string, Corner> = { KeyG: 'sketch', KeyL: 'labels' }

function toggleCorner(panel: Corner) {
  corner.value = corner.value === panel ? null : panel
  if (!corner.value) focusBar()
}

function showNote(id: NoteId) {
  const p = target.value[id]
  if (p) cam.animateTo(cam.centring(p), 420)
  openNote(id, false)
}

/* ---------- keyboard ---------- */
function onGlobalKey(e: KeyboardEvent) {
  if (e.altKey && e.code === 'KeyD') {
    e.preventDefault()
    return switchView(view.value === 'day' ? 'canvas' : 'day')
  }
  // Esc outside a field: the reminder first, then the review.
  if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, textarea, select')) {
    if (reminders.reminder.value) {
      e.preventDefault()
      return reminders.dismiss()
    }
    if (view.value === 'day' && reviewOpen.value) {
      e.preventDefault()
      reviewOpen.value = false
      return
    }
  }
  if (e.altKey && view.value === 'canvas' && (e.code === 'KeyI' || e.code === 'KeyN')) {
    e.preventDefault()
    if (e.code === 'KeyI') showInbox()
    else capturing.value = !capturing.value
    return
  }
  const panel = e.altKey && view.value === 'canvas' ? CORNER_KEYS[e.code] : undefined
  if (panel) {
    e.preventDefault()
    return toggleCorner(panel)
  }
  if (e.key !== '/') return
  const t = e.target as HTMLElement
  if (t.closest('input, textarea, select')) return
  e.preventDefault()
  focusBar()
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKey)
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  void store.load(idFromHash())
  void dayStore.load()
  // On touch screens focusing would pop up the keyboard over the board.
  if (hasFinePointer()) bar.value?.focus()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKey)
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('focus', onReturn)
  document.removeEventListener('visibilitychange', onReturn)
})
</script>

<template>
  <main class="app">
    <!-- Hidden under the Day view: inert, so Tab can't reach its notes. -->
    <BoardCanvas
      ref="canvas"
      :inert="view === 'day'"
      :board="board"
      :positions="shown"
      :sizes="sizes"
      :roots="layout.roots"
      :children="layout.children"
      :ghosts="ghosts"
      :cross-edges="crossEdges"
      :inbox="inbox ? { box: inbox.box, count: loose.size, title: isInbox(board) ? 'Unsorted' : 'Inbox' } : null"
      :fresh="fresh"
      :highlighted="marked"
      :unsaved="store.unsavedNoteIds.value"
      :selected-note="editing?.kind === 'note' ? editing.id : null"
      :selected-relation="editing?.kind === 'relation' ? editing.id : null"
      :cam="cam"
      @open-note="openNote"
      @open-relation="openRelation"
      @open-ghost="openGhost"
      @reorder="store.reorderNote"
      @back-to-bar="focusBar"
      @background-down="closeEditor"
    />

    <template v-if="view === 'canvas'">
      <BoardOverlay
        :load="store.loadState.value"
        :empty="board.notes.length === 0 && !isInbox(board)"
        :error="store.loadError.value"
      />
      <BoardSwitcher @switched="onSwitched" />
      <ToneLegend v-if="store.loadState.value === 'ready' && board.notes.length" :types="board.relationTypes" />
      <SaveStatus :load="store.loadState.value" :save="store.saveState.value" />
      <LabelOverview :open="corner === 'labels'" @toggle="toggleCorner('labels')" @show="showNote" />
      <Sketch :open="corner === 'sketch'" @toggle="toggleCorner('sketch')" />
      <QuickCapture :open="capturing" @toggle="capturing = !capturing" />

      <NoteEditor
        v-if="editing?.kind === 'note' && editorAnchor"
        :key="`n:${editing.id}:${editing.armDelete}`"
        :note-id="editing.id"
        :anchor="editorAnchor"
        :viewport="cam.viewport.value"
        :arm-delete="editing.armDelete"
        :below="(sizeOf(editing.id).height / 2) * cam.camera.value.s + 8"
        @close="(deleted) => closeNoteEditor((editing as { id: NoteId }).id, deleted)"
        @open-relation="openRelation"
        @link="linkFrom"
      />
      <RelationEditor
        v-if="editing?.kind === 'relation' && editorAnchor"
        :key="`r:${editing.id}`"
        :relation-id="editing.id"
        :anchor="editorAnchor"
        :viewport="cam.viewport.value"
        @close="focusBar"
      />
    </template>

    <DayView v-if="view === 'day'" :review="reviewOpen" @review="reviewOpen = $event" @show="showTodo" />
    <ViewSwitch :view="view" @switch="switchView" />
    <NowPill :in-header="view === 'day'" @show="showTodo" />
    <DayNotices />

    <SaveToast v-if="store.saveState.value === 'failed'" :error="store.saveError.value" @retry="store.retrySave" />

    <CommandBar
      ref="bar"
      :ready="store.loadState.value === 'ready'"
      :view="view"
      :actions="barActions"
      @highlight="(ids) => (highlighted = new Set(ids))"
      @peek="onPeek"
      @submitted="onSubmitted"
      @tab-to-nodes="canvas?.focusNote()"
      @retry-load="store.load(idFromHash())"
      @open="openScreen"
    />
  </main>
</template>

<style scoped>
.app {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
</style>
