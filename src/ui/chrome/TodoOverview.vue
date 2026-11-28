<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { isInbox, type BoardId, type Note, type NoteRef } from '../../domain'
import { useBoardStore } from '../state/boardStore'

/**
 * The home page's TODO overview, on the Inbox board: every open TODO on
 * every board, as cards, one group per board. Tap a card to open its board
 * at the note; Done closes the TODO wherever it is.
 */

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ toggle: []; show: [ref: NoteRef]; openBoard: [id: BoardId] }>()

const store = useBoardStore()
const busy = ref<string | null>(null)
const error = ref<string | null>(null)

const groups = computed(() =>
  store.allBoards.value
    .map((b) => ({ id: b.id, name: b.name, inbox: isInbox(b), todos: b.notes.filter((n) => n.labels?.includes('todo')) }))
    .filter((g) => g.todos.length)
    // The Inbox first, then the boards with the most to do.
    .sort((a, b) => Number(b.inbox) - Number(a.inbox) || b.todos.length - a.todos.length),
)
const total = computed(() => groups.value.reduce((n, g) => n + g.todos.length, 0))

const refresh = () => void store.loadAllBoards()
onMounted(refresh)
watch(() => props.open, (open) => open && refresh())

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
  <button class="toggle" type="button" :class="{ on: open }" title="Every TODO, per board" @click="emit('toggle')">
    TODOs everywhere · {{ total }}
  </button>
  <aside v-if="open" class="home" @pointerdown.stop @wheel.stop>
    <div class="title">TODOs <span>· {{ total }} on {{ groups.length }} board{{ groups.length === 1 ? '' : 's' }}</span></div>
    <div v-if="error" class="msg">{{ error }}</div>
    <section v-for="g in groups" :key="g.id">
      <button class="board" type="button" @click="emit('openBoard', g.id)">
        {{ g.name }} <span class="n">{{ g.todos.length }}</span><span class="go">→</span>
      </button>
      <div class="cards">
        <div v-for="n in g.todos" :key="n.id" class="card" :class="{ question: n.labels?.includes('question') }">
          <button class="text" type="button" :title="`Show on ${g.name}`" @click="emit('show', { boardId: g.id, noteId: n.id })">
            {{ n.text }}<span v-if="n.labels?.includes('question')" class="q">?</span>
          </button>
          <button class="done" type="button" :disabled="busy === n.id" @click="done(g.id, n)">Done</button>
        </div>
      </div>
    </section>
    <div v-if="!groups.length" class="none">Nothing to do. Start a note with <code>TODO:</code> to add one.</div>
  </aside>
</template>

<style scoped>
.toggle {
  position: absolute;
  right: 42px;
  top: 32px;
  z-index: 4;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}
.toggle:hover,
.toggle.on {
  color: var(--ink);
  background: var(--surface-2);
}
.home {
  position: absolute;
  right: 12px;
  top: 64px;
  bottom: calc(96px + env(safe-area-inset-bottom, 0px));
  z-index: 3;
  width: min(380px, calc(100vw - 24px));
  overflow-y: auto;
  display: grid;
  align-content: start;
  gap: 14px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  box-shadow: var(--shadow);
}
.title {
  font-size: 15px;
  font-weight: 600;
}
.title span {
  font-weight: 400;
  color: var(--muted);
  font-size: 12px;
}
.board {
  all: unset;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  box-sizing: border-box;
  padding: 2px 2px 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  cursor: pointer;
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
.board .go {
  margin-left: auto;
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}
.card {
  display: grid;
  grid-template-rows: 1fr auto;
  gap: 6px;
  min-height: 74px;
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
  padding: 4px 6px;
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
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}
.done:hover:not(:disabled) {
  border-color: var(--positive);
  color: var(--positive);
}
.none,
.msg {
  font-size: 12px;
  color: var(--muted);
}
.msg {
  color: var(--negative);
}
</style>
