<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import {
  DomainError,
  formatDuration,
  LABELS,
  nameFrom,
  noteById,
  relationsOf,
  relationTypeById,
  splitLabels,
  type Label,
  type NoteId,
  type RelationId,
} from '../../domain'
import type { Point } from '../../layout'
import { parseEstimate } from '../../parser'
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

const text = ref(note.value?.text ?? '')
const labels = ref<Label[]>([...(note.value?.labels ?? [])])
const estimate = ref(note.value?.estimate !== undefined ? formatDuration(note.value.estimate) : '')
const error = ref<string | null>(null)
const armed = ref(false)
const textInput = ref<HTMLInputElement>()
const deleteButton = ref<HTMLButtonElement>()

/** The estimate field in minutes: undefined when empty, null when it can't be read. */
function readEstimate(): number | undefined | null {
  const raw = estimate.value.trim().replace(/^~/, '')
  if (!raw) return undefined
  const m = parseEstimate(raw)
  return m !== null && m > 0 ? m : null
}

function save() {
  const minutes = readEstimate()
  if (minutes === null) {
    error.value = `“${estimate.value.trim()}” is not an estimate: try 30m, 1h or 1h30.`
    return
  }
  try {
    if (minutes !== note.value?.estimate) store.setNoteEstimate(props.noteId, minutes)
    // Same rules as the bar: TODO: and a trailing ? add their label and aren't kept in the text.
    const split = splitLabels(text.value)
    const next = LABELS.filter((l) => labels.value.includes(l) || split.labels.includes(l))
    if (split.text !== note.value?.text || next.join() !== (note.value?.labels ?? []).join())
      store.editNote(props.noteId, split.text, next)
    emit('close', false)
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    error.value = e.message
  }
}

/** Deleting a note with relations takes a second press. */
function remove() {
  if (relations.value.length && !armed.value) {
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
    <div v-if="relations.length" class="rels">
      <button v-for="r in relations" :key="r.id" type="button" @click="emit('openRelation', r.id)">
        <span class="name" :class="`tone-${r.tone}`">{{ r.name }}</span> {{ r.other }}
      </button>
    </div>
    <div v-else class="none">No relations yet. Link it with <code>@</code> from the bar.</div>
    <div class="row">
      <button class="btn primary" type="button" @click="save">Save ↵</button>
      <button ref="deleteButton" class="btn danger" :class="{ armed }" type="button" @click="remove">
        <template v-if="armed">Delete with {{ relations.length }} relation{{ relations.length > 1 ? 's' : '' }}? ⌫ again</template>
        <template v-else>Delete</template>
      </button>
      <span class="hint">Esc closes</span>
    </div>
  </Popover>
</template>

<style scoped>
.rels {
  display: grid;
  gap: 3px;
  font-size: 12px;
  max-height: 140px;
  overflow: auto;
}
.rels button {
  all: unset;
  cursor: pointer;
  padding: 3px 6px;
  border-radius: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rels button:hover,
.rels button:focus-visible {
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
