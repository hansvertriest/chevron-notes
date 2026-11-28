<script setup lang="ts">
import { ref } from 'vue'
import type { BoardId, Note, NoteRef } from '../../domain'
import { TODO_SECTION, type TodoSectionLayout } from '../../layout'
import { useBoardStore } from '../state/boardStore'

/**
 * The home page's TODO section, drawn on the Inbox board's canvas above the
 * unsorted notes: every open TODO on every board, as cards, one group per
 * board. Tap a card to open its board at the note; Done closes the TODO
 * wherever it is. Positions come from `layoutTodoSection`.
 */

defineProps<{
  layout: TodoSectionLayout
  groups: { id: BoardId; name: string; todos: Note[] }[]
}>()
const emit = defineEmits<{ show: [ref: NoteRef]; openBoard: [id: BoardId] }>()

const store = useBoardStore()
const busy = ref<string | null>(null)
const error = ref<string | null>(null)
const { card } = TODO_SECTION
const px = (n: number) => `${n}px`

async function done(boardId: BoardId, note: Note) {
  busy.value = note.id
  error.value = null
  try {
    await store.setLabelsOn(boardId, note.id, note.labels?.filter((l) => l !== 'todo') ?? [])
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div
    class="section"
    :style="{
      left: px(layout.box.minX),
      top: px(layout.box.minY),
      width: px(layout.box.maxX - layout.box.minX),
      height: px(layout.box.maxY - layout.box.minY),
    }"
  >
    <span class="title">TODOs · {{ groups.reduce((n, g) => n + g.todos.length, 0) }}</span>
    <span v-if="error" class="msg">{{ error }}</span>
    <span v-if="!groups.length" class="empty">Nothing to do. Start a note with <code>TODO:</code> to add one.</span>
  </div>
  <template v-for="(g, i) in groups" :key="g.id">
    <template v-if="layout.groups[i]">
      <button
        class="board"
        type="button"
        :style="{ left: px(layout.groups[i]!.heading.x), top: px(layout.groups[i]!.heading.y) }"
        @click.stop="emit('openBoard', g.id)"
      >
        {{ g.name }} <span class="n">{{ g.todos.length }}</span> →
      </button>
      <div
        v-for="(n, k) in g.todos"
        :key="n.id"
        class="card"
        :class="{ question: n.labels?.includes('question') }"
        :style="{
          left: px(layout.groups[i]!.cards[k]!.x),
          top: px(layout.groups[i]!.cards[k]!.y),
          width: px(card.width),
          height: px(card.height),
        }"
      >
        <button class="text" type="button" :title="n.text" @click.stop="emit('show', { boardId: g.id, noteId: n.id })">
          {{ n.text }}<span v-if="n.labels?.includes('question')" class="q">?</span>
        </button>
        <button class="done" type="button" :disabled="busy === n.id" @click.stop="done(g.id, n)">Done</button>
      </div>
    </template>
  </template>
</template>

<style scoped>
.section {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  gap: 10px;
  align-items: baseline;
  padding: 12px 20px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: color-mix(in srgb, var(--surface) 60%, transparent);
  pointer-events: none;
}
.title {
  font-size: 13px;
  font-weight: 600;
}
.empty,
.msg {
  font-size: 12px;
  color: var(--muted);
}
.msg {
  color: var(--negative);
}
.board {
  all: unset;
  position: absolute;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  cursor: pointer;
  white-space: nowrap;
}
.board:hover,
.board:focus-visible {
  color: var(--accent);
}
.board .n {
  padding: 0 6px;
  border-radius: 8px;
  background: var(--surface-2);
  font-weight: 400;
}
.card {
  position: absolute;
  box-sizing: border-box;
  display: grid;
  grid-template-rows: 1fr auto;
  gap: 4px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 9px;
  outline: 2px solid var(--todo);
  outline-offset: -4px;
  background: var(--surface);
}
.card.question {
  background: color-mix(in srgb, var(--question) 18%, var(--surface));
}
.text {
  all: unset;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  padding: 2px 6px;
  font-size: 13px;
  line-height: 1.3;
  overflow-wrap: anywhere;
  cursor: pointer;
  border-radius: 5px;
}
.text:hover,
.text:focus-visible {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.q {
  color: var(--question);
  font-weight: 700;
}
.done {
  justify-self: end;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}
.done:hover:not(:disabled) {
  border-color: var(--positive);
  color: var(--positive);
}
</style>
