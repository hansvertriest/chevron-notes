<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { formatDuration, LABELS, type Label, type Note, type NoteId } from '../../domain'
import { LABEL_TEXT } from '../labels'
import { useBoardStore } from '../state/boardStore'

/**
 * The side panel on the left: every open question and TODO on the board,
 * to jump to or to mark answered or done. The pill above it shows the counts.
 */

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ toggle: []; show: [id: NoteId] }>()

const store = useBoardStore()
const panel = ref<HTMLElement>()

const groups = computed(() =>
  LABELS.map((label) => ({ label, notes: store.board.value.notes.filter((n) => n.labels?.includes(label)) })),
)
const count = computed(() => store.board.value.notes.filter((n) => n.labels?.length).length)
const countOf = (label: Label) => groups.value.find((g) => g.label === label)?.notes.length ?? 0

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
  <button
    class="toggle"
    type="button"
    :class="{ on: open, some: count }"
    title="Questions and TODOs on this board (Alt+L)"
    @click="emit('toggle')"
  >
    <span class="mark q">?</span> {{ countOf('question') }}
    <span class="sep">·</span>
    <span class="mark t">TODO</span> {{ countOf('todo') }}
  </button>
  <div v-if="open" ref="panel" class="panel box" tabindex="-1" @keydown="onKey" @pointerdown.stop @wheel.stop>
    <section v-for="g in groups" :key="g.label">
      <div class="hd">{{ LABEL_TEXT[g.label].plural }} · {{ g.notes.length }}</div>
      <div v-for="n in g.notes" :key="n.id" class="row">
        <button class="text" type="button" :title="`Show “${n.text}”`" @click="emit('show', n.id)">{{ n.text }}</button>
        <span v-if="g.label === 'todo' && n.estimate" class="est">~{{ formatDuration(n.estimate) }}</span>
        <button class="done" type="button" @click="resolve(n, g.label)">{{ LABEL_TEXT[g.label].done }}</button>
      </div>
      <div v-if="!g.notes.length" class="none">None open.</div>
    </section>
    <div class="foot">tap a note to show it · alt+l · esc</div>
  </div>
</template>

<style scoped>
.toggle {
  position: absolute;
  left: 10px;
  top: 64px;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}
.toggle.some {
  color: var(--ink);
}
.toggle:hover,
.toggle.on {
  color: var(--ink);
  background: var(--surface-2);
}
.mark {
  font-size: 10px;
  font-weight: 700;
  color: var(--question);
}
.sep {
  color: var(--muted);
}
.panel {
  position: absolute;
  left: 10px;
  top: 96px;
  z-index: 4;
  width: min(320px, calc(100vw - 20px));
  max-height: calc(100% - 210px);
  overflow: auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding: 10px;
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
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 13px;
  overflow-wrap: anywhere;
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
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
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
