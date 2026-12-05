<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { formatDuration, LABELS, type Label, type Note, type NoteId } from '../../domain'
import { LABEL_TEXT } from '../labels'
import { useBoardStore } from '../state/boardStore'

/** Every open question and TODO on the board, to jump to or to mark answered or done. */

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ toggle: []; show: [id: NoteId] }>()

const store = useBoardStore()
const panel = ref<HTMLElement>()

const groups = computed(() =>
  LABELS.map((label) => ({ label, notes: store.board.value.notes.filter((n) => n.labels?.includes(label)) })),
)
const count = computed(() => store.board.value.notes.filter((n) => n.labels?.length).length)

function focusFirst() {
  void nextTick(() => (panel.value?.querySelector<HTMLElement>('button') ?? panel.value)?.focus())
}

watch(
  () => props.open,
  (open) => open && focusFirst(),
)

/** Answering or finishing removes the label; focus moves on so the keyboard can keep going. */
function resolve(note: Note, label: Label) {
  store.setNoteLabels(note.id, note.labels?.filter((l) => l !== label) ?? [])
  focusFirst()
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  emit('toggle')
}
</script>

<template>
  <button class="toggle" type="button" :class="{ on: open }" title="Questions and TODOs (Alt+L)" @click="emit('toggle')">
    ☐ {{ count }}
  </button>
  <div v-if="open" ref="panel" class="panel" tabindex="-1" @keydown="onKey">
    <section v-for="g in groups" :key="g.label">
      <div class="hd">{{ LABEL_TEXT[g.label].plural }} · {{ g.notes.length }}</div>
      <div v-for="n in g.notes" :key="n.id" class="row">
        <button class="text" type="button" :title="n.text" @click="emit('show', n.id)">{{ n.text }}</button>
        <span v-if="g.label === 'todo' && n.estimate" class="est">~{{ formatDuration(n.estimate) }}</span>
        <button class="done" type="button" @click="resolve(n, g.label)">{{ LABEL_TEXT[g.label].done }}</button>
      </div>
      <div v-if="!g.notes.length" class="none">None open.</div>
    </section>
    <div class="foot">alt+l · esc</div>
  </div>
</template>

<style scoped>
.toggle {
  position: absolute;
  right: 38px;
  top: 32px;
  z-index: 4;
  height: 24px;
  padding: 0 7px;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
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
  width: 300px;
  max-height: 60vh;
  overflow: auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow);
  outline: none;
}
.hd {
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.text {
  all: unset;
  flex: 1;
  min-width: 0;
  padding: 3px 6px;
  border-radius: 5px;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.text:hover,
.text:focus-visible {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.est {
  flex: none;
  font: 11px var(--mono);
  color: var(--muted);
}
.done {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.done:hover,
.done:focus-visible {
  border-color: var(--positive);
  color: var(--positive);
  outline: none;
}
.none,
.foot {
  font-size: 11px;
  color: var(--muted);
}
</style>
