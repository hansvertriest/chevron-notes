<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import {
  DomainError,
  formatDuration,
  graphOf,
  INBOX_ID,
  searchNotes,
  type Board,
  type BoardId,
  LABELS,
  nameFrom,
  noteById,
  relationsOf,
  relationTypeById,
  setNoteEstimate,
  setNoteLabels,
  splitLabels,
  updateNoteText,
  type Label,
  type NoteId,
  type RelationId,
} from '../../domain'
import type { Point } from '../../layout'
import { readEstimateField } from '../../parser'
import { LABEL_TEXT } from '../labels'
import { useBoardStore } from '../state/boardStore'
import { hasFinePointer } from '../viewport'
import Popover from './Popover.vue'

const props = defineProps<{
  noteId: NoteId
  anchor: Point
  viewport: { width: number; height: number }
  /** Opened with Backspace: go straight to deleting. */
  armDelete: boolean
  /** Screen distance from the anchor (the note's centre) to just below the note. */
  below: number
}>()

const emit = defineEmits<{
  /** `deleted` tells the parent the note is gone, so focus goes back to the bar. */
  close: [deleted: boolean]
  openRelation: [id: RelationId]
  /** Start a chain from this note in the bar. */
  link: [text: string]
}>()

const store = useBoardStore()
const note = computed(() => noteById(store.board.value, props.noteId))
const relations = computed(() =>
  relationsOf(store.board.value, props.noteId).map((r) => {
    const other = noteById(store.board.value, r.from === props.noteId ? r.to : r.from)
    const type = relationTypeById(store.board.value, r.typeId)
    return {
      id: r.id,
      name: type?.plain ? '→' : nameFrom(store.board.value, r, props.noteId),
      tone: type?.tone ?? 'neutral',
      other: other?.text ?? '?',
    }
  }),
)

/* ---------- cross-board links ---------- */
const crossLinks = computed(() =>
  store.crossLinks.value
    .filter((c) => c.noteId === props.noteId)
    .map((c) => ({
      id: c.link.id,
      name: c.link.type.plain ? '→' : c.fromHere ? c.link.type.canonical : c.link.type.inverse,
      tone: c.link.type.tone,
      other: c.text ?? (c.loaded ? '(deleted note)' : '…'),
      boardName: c.boardName,
    })),
)

/** Every relation name of this board, each side of a pair once: `blocked-by`, `blocks`, … */
const relationNames = computed(() =>
  store.board.value.relationTypes.flatMap((t) =>
    t.plain || t.canonical === t.inverse
      ? [{ key: `${t.id}:1`, label: t.plain ? '→ (plain link)' : t.canonical, typeId: t.id, canonical: true }]
      : [
          { key: `${t.id}:1`, label: t.canonical, typeId: t.id, canonical: true },
          { key: `${t.id}:0`, label: t.inverse, typeId: t.id, canonical: false },
        ],
  ),
)

const linking = ref(false)
const linkBoard = ref<BoardId | ''>('')
const linkBoardData = ref<Board | null>(null)
const linkQuery = ref('')
const linkName = ref('plain:1')
const matches = computed(() => (linkBoardData.value ? searchNotes(linkBoardData.value, linkQuery.value, 8) : []))

async function pickLinkBoard() {
  linkBoardData.value = null
  if (!linkBoard.value) return
  try {
    linkBoardData.value = await store.boardFor(linkBoard.value)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

async function linkTo(farNoteId: string) {
  const name = relationNames.value.find((n) => n.key === linkName.value) ?? relationNames.value[0]
  if (!name || !linkBoard.value) return
  busy.value = true
  error.value = null
  try {
    await store.linkAcross(props.noteId, { boardId: linkBoard.value, noteId: farNoteId }, name.typeId, name.canonical)
    linking.value = false
    linkQuery.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function toggleLinking() {
  linking.value = !linking.value
  moving.value = false
}

/* ---------- moving a note, or its whole graph, to another board ---------- */
const moving = ref(false)
const wholeGraph = ref(false)
/** How many notes the whole graph has, this note included. */
const graphSize = computed(() => graphOf(store.board.value, props.noteId).length)
const busy = ref(false)
const targets = computed(() => {
  const others = store.boards.value.filter((b) => b.id !== store.board.value.id)
  return [...others.filter((b) => b.id === INBOX_ID), ...others.filter((b) => b.id !== INBOX_ID)]
})

async function moveTo(id: string) {
  busy.value = true
  error.value = null
  try {
    await store.moveNoteTo(props.noteId, id, wholeGraph.value && graphSize.value > 1)
    emit('close', true)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

const text = ref(note.value?.text ?? '')
const labels = ref<Label[]>([...(note.value?.labels ?? [])])
const estimate = ref(note.value?.estimate !== undefined ? formatDuration(note.value.estimate) : '')
const error = ref<string | null>(null)
const armed = ref(false)
const textInput = ref<HTMLInputElement>()
const deleteButton = ref<HTMLButtonElement>()

/**
 * Checks the text, labels and estimate together before anything is written,
 * so a bad text doesn't leave a changed estimate behind.
 */
function save() {
  const minutes = readEstimateField(estimate.value)
  if (typeof minutes === 'string') {
    error.value = minutes
    return
  }
  // Same rules as the bar: TODO: and a trailing ? add their label and aren't kept in the text.
  const split = splitLabels(text.value)
  const next = LABELS.filter((l) => labels.value.includes(l) || split.labels.includes(l))
  const editText = split.text !== note.value?.text || next.join() !== (note.value?.labels ?? []).join()
  const editEstimate = minutes !== note.value?.estimate
  try {
    // A dry run on the board as it is: throws on anything the store would refuse.
    let b = store.board.value
    if (editText) b = setNoteLabels(updateNoteText(b, props.noteId, split.text), props.noteId, next)
    if (editEstimate) setNoteEstimate(b, props.noteId, minutes)
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    error.value = e.message
    return
  }
  if (editText) store.editNote(props.noteId, split.text, next)
  if (editEstimate) store.setNoteEstimate(props.noteId, minutes)
  emit('close', false)
}

/** Deleting a note with relations takes a second press. */
function remove() {
  if ((relations.value.length || crossLinks.value.length) && !armed.value) {
    armed.value = true
    void nextTick(() => deleteButton.value?.focus({ preventScroll: true }))
    return
  }
  store.deleteNote(props.noteId)
  emit('close', true)
}

function onKey(e: KeyboardEvent) {
  // The text and the estimate: Backspace there edits, it doesn't delete the note.
  const inText = e.target instanceof HTMLInputElement && e.target.type !== 'checkbox'
  if (e.key === 'Escape') emit('close', false)
  else if (e.key === 'Enter' && inText) save()
  else if ((e.key === 'Backspace' || e.key === 'Delete') && (!inText || e.metaKey || e.ctrlKey)) remove()
  else return
  e.preventDefault()
}

onMounted(() => {
  if (props.armDelete) remove()
  else {
    // On touch screens, wait for a tap: focusing would pop up the keyboard straight away.
    if (!hasFinePointer()) return
    textInput.value?.focus({ preventScroll: true })
    textInput.value?.select()
  }
})
</script>

<template>
  <Popover v-if="note" :anchor="anchor" :viewport="viewport" :below="below" @keydown="onKey">
    <div class="hd">Note</div>
    <input ref="textInput" v-model="text" aria-label="Note text" @input="error = null" />
    <label v-for="l in LABELS" :key="l" class="q">
      <input v-model="labels" type="checkbox" :value="l" /> {{ LABEL_TEXT[l].name }}
      <span class="hint">{{ LABEL_TEXT[l].hint }}</span>
    </label>
    <label class="est">
      Estimate
      <input
        v-model="estimate"
        aria-label="Estimate"
        placeholder="30m, 1h30"
        inputmode="text"
        autocomplete="off"
        spellcheck="false"
        @input="error = null"
      />
      <span class="hint">how long it takes as a todo</span>
    </label>
    <div v-if="error" class="msg">{{ error }}</div>
    <div v-if="relations.length || crossLinks.length" class="rels">
      <button v-for="r in relations" :key="r.id" type="button" @click="emit('openRelation', r.id)">
        <span class="name" :class="`tone-${r.tone}`">{{ r.name }}</span> {{ r.other }}
      </button>
      <div v-for="c in crossLinks" :key="c.id" class="cross">
        <span class="name" :class="`tone-${c.tone}`">{{ c.name }}</span>
        <span class="far">{{ c.other }} <span class="on">· {{ c.boardName }}</span></span>
        <button class="x" type="button" title="Remove this link" :disabled="busy" @click="store.unlinkAcross(c.id)">×</button>
      </div>
    </div>
    <div v-else class="none">Not linked yet, so it waits in the inbox.</div>

    <div class="row">
      <button class="btn" type="button" @click="emit('link', note.text)">Link from the bar</button>
      <button class="btn" type="button" :class="{ on: linking }" @click="toggleLinking">Link to another board…</button>
      <button class="btn" type="button" :class="{ on: moving }" @click="(moving = !moving), (linking = false)">Move to…</button>
    </div>

    <div v-if="linking" class="linkform">
      <div class="pair">
        <select v-model="linkName" aria-label="Relation">
          <option v-for="n in relationNames" :key="n.key" :value="n.key">{{ n.label }}</option>
        </select>
        <select v-model="linkBoard" aria-label="Board" @change="pickLinkBoard">
          <option value="">Board…</option>
          <option v-for="b in targets" :key="b.id" :value="b.id">{{ b.name }}</option>
        </select>
      </div>
      <template v-if="linkBoardData">
        <input v-model="linkQuery" placeholder="Find a note on that board" aria-label="Find a note" />
        <div class="targets">
          <button v-for="n in matches" :key="n.id" type="button" :disabled="busy" @click="linkTo(n.id)">{{ n.text }}</button>
          <span v-if="!matches.length" class="none">No notes match.</span>
        </div>
      </template>
    </div>

    <div v-if="moving" class="targets">
      <div v-if="graphSize > 1" class="which wide" role="radiogroup" aria-label="What to move">
        <label><input v-model="wholeGraph" type="radio" :value="false" /> Just this note</label>
        <label><input v-model="wholeGraph" type="radio" :value="true" /> The whole graph ({{ graphSize }} notes)</label>
      </div>
      <span v-if="relations.length && !wholeGraph" class="none wide">
        Its {{ relations.length }} relation{{ relations.length > 1 ? 's' : '' }} here become{{ relations.length > 1 ? '' : 's' }} cross-board links.
      </span>
      <span v-else-if="wholeGraph && graphSize > 1" class="none wide">The notes keep their relations; cross-board links go along.</span>
      <button v-for="b in targets" :key="b.id" type="button" :disabled="busy" @click="moveTo(b.id)">{{ b.name }}</button>
      <span v-if="!targets.length" class="none">No other boards yet.</span>
    </div>
    <div class="row">
      <button class="btn primary" type="button" @click="save">Save ↵</button>
      <button ref="deleteButton" class="btn danger" :class="{ armed }" type="button" @click="remove">
        <template v-if="armed">Delete with its links? ⌫ again</template>
        <template v-else>Delete</template>
      </button>
      <span class="hint">Esc closes</span>
    </div>
  </Popover>
</template>

<style scoped>
.cross {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 3px 6px;
}
.far {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.far .on {
  color: var(--accent);
}
.x {
  flex: none;
  width: 22px;
  height: 22px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.x:hover {
  border-color: var(--negative);
  color: var(--negative);
}
.linkform {
  display: grid;
  gap: 6px;
}
.pair {
  display: flex;
  gap: 6px;
}
.pair select,
.linkform input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: 12px;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  color: var(--ink);
}
.wide {
  flex-basis: 100%;
}
.which {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 12px;
}
.which label {
  display: flex;
  gap: 5px;
  align-items: center;
  cursor: pointer;
}
.targets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 140px;
  overflow: auto;
}
.targets button {
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  font-size: 12px;
  cursor: pointer;
}
.targets button:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.btn.on {
  background: var(--surface-2);
}
.rels {
  display: grid;
  gap: 3px;
  font-size: 12px;
  max-height: 140px;
  overflow: auto;
}
.rels > button {
  all: unset;
  cursor: pointer;
  padding: 3px 6px;
  border-radius: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rels > button:hover,
.rels > button:focus-visible {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.name {
  font-family: var(--mono);
  color: var(--tone);
}
.q {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
}
.q input {
  accent-color: var(--question);
}
.q .hint {
  color: var(--muted);
}
.est {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
}
.est input {
  width: 7em;
  font-family: var(--mono);
}
.est .hint {
  color: var(--muted);
}
.none {
  font-size: 12px;
  color: var(--muted);
}
</style>
