<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DomainError, INBOX_ID, isInbox, looseNotes, type BoardId, type Note, type NoteId } from '../../domain'
import { useBoardStore } from '../state/boardStore'

/**
 * The board's inbox: the notes on this board that aren't linked to anything
 * yet. They wait here instead of on the canvas. Tap a note to start a chain
 * from it in the bar, move it to another board, or delete it.
 * On the Inbox board this is where every quick note shows up.
 */

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ toggle: []; link: [text: string] }>()

const store = useBoardStore()
const notes = computed(() => looseNotes(store.board.value).slice().reverse())
const onInbox = computed(() => isInbox(store.board.value))

/** The note whose "Move to…" list is open, or whose delete is armed. */
const moving = ref<NoteId | null>(null)
const armed = ref<NoteId | null>(null)
const message = ref<string | null>(null)
const busy = ref(false)

/** Where a note can go: every other board, the Inbox first. */
const targets = computed(() => {
  const others = store.boards.value.filter((b) => b.id !== store.board.value.id)
  return [...others.filter((b) => b.id === INBOX_ID), ...others.filter((b) => b.id !== INBOX_ID)]
})

watch(
  () => store.board.value.id,
  () => {
    moving.value = armed.value = message.value = null
  },
)

function toggleMove(id: NoteId) {
  armed.value = null
  moving.value = moving.value === id ? null : id
}

async function move(note: Note, to: BoardId, name: string) {
  busy.value = true
  message.value = null
  try {
    await store.moveNoteTo(note.id, to)
    moving.value = null
    message.value = `Moved “${note.text}” to ${name}.`
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e)
    if (!(e instanceof DomainError)) console.error(e)
  } finally {
    busy.value = false
  }
}

function remove(id: NoteId) {
  moving.value = null
  if (armed.value !== id) return void (armed.value = id)
  armed.value = null
  store.deleteNote(id)
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  if (moving.value || armed.value) moving.value = armed.value = null
  else emit('toggle')
}
</script>

<template>
  <button
    class="toggle"
    type="button"
    :class="{ on: open, some: notes.length }"
    :title="onInbox ? 'Unsorted notes (Alt+I)' : 'Notes not linked yet (Alt+I)'"
    @click="emit('toggle')"
  >
    {{ onInbox ? 'Unsorted' : 'Inbox' }} · {{ notes.length }}
  </button>
  <div v-if="open" class="panel box" tabindex="-1" @keydown="onKey" @pointerdown.stop @wheel.stop>
    <div class="hd">{{ onInbox ? 'Unsorted' : 'Not linked yet' }} · {{ notes.length }}</div>
    <div v-for="n in notes" :key="n.id" class="item">
      <div class="row">
        <button class="text" type="button" :title="`Link “${n.text}” in the bar`" @click="emit('link', n.text)">
          <span v-if="n.labels?.includes('todo')" class="tag">TODO</span>{{ n.text }}<span v-if="n.labels?.includes('question')" class="tag">?</span>
        </button>
        <button class="act" type="button" :class="{ on: moving === n.id }" :disabled="busy" @click="toggleMove(n.id)">Move…</button>
        <button class="act del" type="button" :class="{ armed: armed === n.id }" :title="'Delete'" @click="remove(n.id)">
          {{ armed === n.id ? 'Delete?' : '×' }}
        </button>
      </div>
      <div v-if="moving === n.id" class="targets">
        <button v-for="b in targets" :key="b.id" type="button" :disabled="busy" @click="move(n, b.id, b.name)">{{ b.name }}</button>
        <div v-if="!targets.length" class="none">No other boards yet. Create one in the board menu.</div>
      </div>
    </div>
    <div v-if="!notes.length" class="none">
      {{ onInbox ? 'Nothing to sort. Quick notes (+) land here.' : 'Every note on this board is linked.' }}
    </div>
    <div v-if="message" class="msg">{{ message }}</div>
    <div class="foot">tap a note to link it · alt+i · esc</div>
  </div>
</template>

<style scoped>
.toggle {
  position: absolute;
  left: 10px;
  top: 64px;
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
.toggle.some {
  color: var(--ink);
  border-color: color-mix(in srgb, var(--accent) 50%, var(--line));
}
.toggle:hover,
.toggle.on {
  color: var(--ink);
  background: var(--surface-2);
}
.panel {
  position: absolute;
  left: 10px;
  top: 94px;
  z-index: 4;
  width: min(320px, calc(100vw - 20px));
  max-height: calc(100% - 200px);
  overflow: auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  padding: 10px;
  outline: none;
}
.hd {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.row {
  display: flex;
  gap: 4px;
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
.tag {
  margin: 0 4px;
  padding: 0 4px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  color: var(--caution);
  border: 1px solid currentColor;
}
.act {
  flex: none;
  min-width: 30px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}
.act:hover:not(:disabled),
.act.on {
  color: var(--ink);
  background: var(--surface-2);
}
.act.del.armed {
  border-color: var(--negative);
  color: var(--negative);
}
.targets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 0 6px 8px;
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
.none,
.foot {
  font-size: 11px;
  color: var(--muted);
}
.msg {
  font-size: 12px;
  color: var(--muted);
}
</style>
