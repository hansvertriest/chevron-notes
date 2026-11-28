<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  DEFAULT_BLOCK_MINUTES,
  DomainError,
  formatDuration,
  fitBlock,
  formatSpan,
  relationsOf,
  type ChainResult,
  type Note,
  type NoteId,
  type RelationTypeDraft,
} from '../../domain'
import {
  applyPick,
  commandQuery,
  commandSuggestions,
  completionContext,
  noteInsert,
  noteOptions,
  parseCommand,
  relationInsert,
  relationOptions,
  type CommandName,
  type RelationOption,
} from '../../parser'
import { joinsToday, type BarActions, type BarView } from '../state/barActions'
import { useBoardStore } from '../state/boardStore'
import { useDayStore } from '../state/dayStore'
import DefineRelation from './DefineRelation.vue'
import PreviewChips, { type PlanChip } from './PreviewChips.vue'
import { useMediaQuery } from '../viewport'

const props = defineProps<{
  ready: boolean
  /** The Day view sends standalone todos to the Todos board and puts every todo on today. */
  view: BarView
  actions: BarActions
}>()
const emit = defineEmits<{
  /** Notes the input refers to, to light up on the canvas. */
  highlight: [ids: NoteId[]]
  /** The note suggestion under the cursor, for the canvas to pan to. */
  peek: [id: NoteId | null]
  submitted: [result: ChainResult]
  tabToNodes: []
  retryLoad: []
  /** `/today` or `/wrap`: the screen to show. */
  open: [screen: 'day' | 'review']
}>()

const store = useBoardStore()
const day = useDayStore()
const narrow = useMediaQuery('(max-width: 640px)')
const input = ref<HTMLTextAreaElement>()
const definePanel = ref<InstanceType<typeof DefineRelation>>()
const value = ref('')
const cursor = ref(0)
/** Esc closes the suggestions until the next keystroke. */
const suppressed = ref(false)
const selected = ref(0)
const message = ref<string | null>(null)
const defining = ref<{ name: string; error: string | null } | null>(null)

/** Where the chain goes: the open board, or in the Day view the Todos board. */
const target = computed(() => props.actions.target(value.value, props.view))
const board = computed(() => props.actions.boardFor(target.value))
/** In the Day view, text without `TODO:` previews as the todo it will become. */
const chain = computed(() => props.actions.resolve(board.value, value.value, props.view))
/** A known `/word` at the start: a command, not a note. */
const command = computed(() => parseCommand(value.value))
const context = computed(() => {
  if (suppressed.value || defining.value) return null
  const c = completionContext(board.value, value.value.slice(0, cursor.value))
  // A command only links notes: `/now @better logging`.
  return command.value && c?.kind !== 'note' ? null : c
})

/** What ↵ will do with the command typed, so `/now pr` shows which todo it means. */
const commandPreview = computed<{ text: string; bad?: boolean } | null>(() => {
  const c = command.value
  if (!c) return null
  const running = day.running.value
  const next = day.upNext.value
  const quote = (t: string) => `“${t}”`
  switch (c.name) {
    case 'today':
      return { text: 'Open the Day view' }
    case 'wrap':
      return { text: 'Open the end-of-day review' }
    case 'stop':
      return running ? { text: `■ Stop ${quote(running.text)}` } : { text: 'No timer is running', bad: true }
    case 'next':
      return next ? { text: `▶ Start ${quote(next.text)}` } : { text: 'Nothing else is on today', bad: true }
    case 'done':
      if (!running) return { text: 'No timer is running', bad: true }
      return { text: `✓ Finish ${quote(running.text)}${next ? ` · ▶ ${quote(next.text)}` : ''}` }
    case 'now': {
      const { query, note } = commandQuery(c.arg)
      if (!query) return next ? { text: `▶ Start ${quote(next.text)} (next)` } : { text: 'Nothing is on today', bad: true }
      const found = day.findTodo(query, note)
      return typeof found === 'string' ? { text: found, bad: true } : { text: `▶ Start ${quote(found.text)}` }
    }
  }
  return null
})
const busy = ref(false)

/** Chips after each node: a bad `~`/`@time`, and for todos joining today their estimate, block and "today". */
const planChips = computed<PlanChip[][]>(() =>
  chain.value.parts.map((p) => {
    if (p.kind !== 'node') return []
    const chips: PlanChip[] = []
    if (p.plan?.error) chips.push({ kind: 'err', text: p.plan.error })
    if (!joinsToday(p, props.view)) return chips
    const note = p.noteId ? board.value.notes.find((n) => n.id === p.noteId) : undefined
    const estimate = p.plan?.estimate ?? note?.estimate
    if (estimate !== undefined) chips.push({ kind: 'est', text: `~${formatDuration(estimate)}` })
    if (p.plan?.at !== undefined) {
      // The block as it will be saved: at least 15 minutes, and inside the day.
      const block = fitBlock(p.plan.at, estimate ?? DEFAULT_BLOCK_MINUTES)
      chips.push({ kind: 'time', text: formatSpan(block.start, block.minutes) })
    }
    chips.push({ kind: 'day', text: 'today' })
    return chips
  }),
)
/** Plan errors already show as a chip. */
const planErrors = computed(() => new Set(planChips.value.flat().filter((c) => c.kind === 'err').map((c) => c.text)))

type Suggestions =
  | { kind: 'command'; items: { name: CommandName; hint: string }[]; start: 0 }
  | { kind: 'note'; items: Note[]; start: number }
  | { kind: 'relation'; items: RelationOption[]; start: number }
  | { kind: null; items: []; start: 0 }

const suggestions = computed<Suggestions>(() => {
  const commands = suppressed.value || defining.value ? [] : commandSuggestions(value.value)
  if (commands.length) return { kind: 'command', items: commands, start: 0 }
  const c = context.value
  if (c?.kind === 'note') return { kind: 'note', items: noteOptions(board.value, c.query), start: c.start }
  if (c?.kind === 'relation')
    return { kind: 'relation', items: relationOptions(board.value.relationTypes, c.query), start: c.start }
  return { kind: null, items: [], start: 0 }
})

watch(suggestions, () => (selected.value = 0))

const peeked = computed(() => (suggestions.value.kind === 'note' ? (suggestions.value.items[selected.value]?.id ?? null) : null))
watch(peeked, (id) => emit('peek', id))

watch(chain, (c) => {
  if (target.value.standalone || command.value) return emit('highlight', [])
  const ids = c.parts.flatMap((p) => (p.kind === 'node' && p.noteId ? [p.noteId] : []))
  emit('highlight', ids)
})

/** Errors wait until the chain looks finished, so typing ` -improves> ` doesn't flash red. */
const shownMessage = computed(() => {
  if (message.value) return message.value
  if (command.value) return null
  if (/\s\/?-[a-z0-9_-]*>?\s*$/i.test(value.value)) return null
  return chain.value.errors.find((e) => !planErrors.value.has(e)) ?? null
})

function syncCursor() {
  cursor.value = input.value?.selectionStart ?? value.value.length
}

/** The bar wraps and grows with its text, up to a few lines, then scrolls. */
function autoGrow() {
  const el = input.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

function onInput() {
  // One chain is one line: pasted line breaks become spaces.
  if (/[\r\n]/.test(value.value)) value.value = value.value.replace(/\s*[\r\n]+\s*/g, ' ')
  suppressed.value = false
  message.value = null
  syncCursor()
}

watch(value, () => void nextTick(autoGrow))

function setValue(v: string, pos: number) {
  value.value = v
  cursor.value = pos
  void nextTick(() => input.value?.setSelectionRange(pos, pos))
}

function pick(i = selected.value) {
  const s = suggestions.value
  const item = s.items[i]
  if (!item) return
  if (s.kind === 'command') {
    const name = (item as { name: CommandName }).name
    // Commands that take nothing run at once; /now waits for what to start.
    if (name === 'now') return setValue('/now ', 5)
    setValue(`/${name}`, name.length + 1)
    return void submit()
  }
  const insert = s.kind === 'note' ? noteInsert(item as Note) : relationInsert(item as RelationOption)
  const r = applyPick(value.value, cursor.value, s.start, insert)
  setValue(r.value, r.cursor)
}

async function submit() {
  if (!props.ready) return emit('retryLoad')
  // While a relation is being defined, ↵ (typed or tapped) creates it and then adds the chain.
  if (defining.value) return definePanel.value?.create()
  if (!value.value.trim() || busy.value) return
  if (command.value) return runCommand()
  const c = chain.value
  const error = c.errors[0]
  if (error) {
    // A bad ~ or @time already shows as a red chip.
    if (!planErrors.value.has(error)) message.value = error
    return
  }
  const unknown = c.unknownNames[0]
  if (unknown && !target.value.standalone) {
    defining.value = { name: unknown, error: null }
    return
  }
  if (!c.plan && !unknown) return
  const typed = value.value
  busy.value = true
  try {
    const r = await props.actions.submit(typed, props.view)
    if (value.value === typed) setValue('', 0)
    if (r.warning) message.value = r.warning
    if (!r.target.standalone) emit('submitted', r.result)
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

async function runCommand() {
  const cmd = command.value!
  const typed = value.value
  busy.value = true
  try {
    const r = await props.actions.command(cmd)
    if (r.error) {
      message.value = r.error
      return
    }
    if (value.value === typed) setValue('', 0)
    if (r.open) emit('open', r.open)
  } finally {
    busy.value = false
  }
}

function define(draft: RelationTypeDraft) {
  try {
    store.defineRelationType(draft)
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    defining.value = { name: draft.name, error: e.message }
    return
  }
  defining.value = null
  focus()
  submit()
}

function cancelDefine() {
  defining.value = null
  focus()
}

function onKey(e: KeyboardEvent) {
  const n = suggestions.value.items.length
  if (n) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      selected.value = (selected.value + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      pick()
    } else if (e.key === 'Escape') {
      suppressed.value = true
    } else return
    e.preventDefault()
    return
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    submit()
  } else if (e.key === 'Escape' && defining.value) {
    cancelDefine()
  } else if (e.key === 'Tab' && !e.shiftKey && !value.value && store.board.value.notes.length) {
    e.preventDefault()
    emit('tabToNodes')
  } else if (e.key === 'Escape') {
    message.value = null
  }
}

function degree(id: NoteId) {
  const n = relationsOf(board.value, id).length
  return `${n} relation${n === 1 ? '' : 's'}`
}

function relationHint(o: RelationOption) {
  if (o.define) return 'new relation: you’ll define it on ↵'
  if (o.type.plain) return 'plain link, no name'
  if (!o.canonical) return `shown as ← ${o.type.canonical}`
  return o.type.canonical === o.type.inverse ? 'symmetric' : 'shown as is'
}

function focus() {
  input.value?.focus({ preventScroll: true })
}

/** Starts a chain from an existing note: its exact text reuses it, so a relation can follow. */
function startFrom(text: string) {
  const v = `${text} `
  setValue(v, v.length)
  message.value = null
  focus()
}
defineExpose({ focus, startFrom })
</script>

<template>
  <div class="bar">
    <div v-if="defining" class="box pop">
      <DefineRelation ref="definePanel" :key="defining.name" :name="defining.name" :error="defining.error" @create="define" @cancel="cancelDefine" />
    </div>
    <div v-else-if="suggestions.items.length" class="box pop" role="listbox">
      <div class="hd">
        <template v-if="suggestions.kind === 'command'">Command · <kbd>↑↓</kbd> <kbd>Tab</kbd></template>
        <template v-else-if="suggestions.kind === 'note'">Link an existing note · <kbd>↑↓</kbd> <kbd>Tab</kbd></template>
        <template v-else>Relation · <kbd>↑↓</kbd> <kbd>Tab</kbd> · the canvas always shows the first name of a pair</template>
      </div>
      <template v-if="suggestions.kind === 'command'">
        <div
          v-for="(c, i) in suggestions.items"
          :key="c.name"
          class="it"
          :class="{ on: i === selected }"
          role="option"
          :aria-selected="i === selected"
          @mousedown.prevent
          @click="pick(i)"
          @mouseenter="selected = i"
        >
          <span class="mono">/{{ c.name }}</span><span class="sub">{{ c.hint }}</span>
        </div>
      </template>
      <template v-else-if="suggestions.kind === 'note'">
        <div
          v-for="(n, i) in suggestions.items"
          :key="n.id"
          class="it"
          :class="{ on: i === selected }"
          role="option"
          :aria-selected="i === selected"
          @mousedown.prevent
          @click="pick(i)"
          @mouseenter="selected = i"
        >
          <span class="txt">@ {{ n.text }}</span><span class="sub">{{ degree(n.id) }}</span>
        </div>
      </template>
      <template v-else>
        <div
          v-for="(o, i) in suggestions.items"
          :key="o.define ? `define:${o.name}` : `${o.type.id}:${o.name}`"
          class="it"
          :class="{ on: i === selected }"
          role="option"
          :aria-selected="i === selected"
          @mousedown.prevent
          @click="pick(i)"
          @mouseenter="selected = i"
        >
          <span class="dot" :class="o.define ? 'dashed' : `tone-${o.type.tone}`"></span>
          <span class="mono">{{ o.name }}</span>
          <span class="sub">{{ relationHint(o) }}</span>
        </div>
      </template>
    </div>

    <div class="box">
      <div v-if="commandPreview" class="cmd" :class="{ bad: commandPreview.bad || message }" role="status">
        {{ message ?? commandPreview.text }}
      </div>
      <PreviewChips
        v-else-if="value.trim()"
        :chain="chain"
        :plan-chips="planChips"
        :board-name="view === 'day' ? target.boardName : null"
        :message="shownMessage"
      />
      <div class="in-row">
        <span class="prompt">›</span>
        <textarea
          ref="input"
          v-model="value"
          rows="1"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          enterkeyhint="send"
          aria-label="Command bar"
          :placeholder="
            view === 'day'
              ? narrow
                ? 'TODO: … ~20m @11:00'
                : 'TODO: … ~20m @11:00 · goes to Todos, or @ to link a note'
              : narrow
                ? 'Type a thought…'
                : 'Type a thought · @ to link a note · space - for a relation'
          "
          @input="onInput"
          @keydown="onKey"
          @keyup="syncCursor"
          @click="syncCursor"
          @select="syncCursor"
        ></textarea>
        <button class="send" type="button" aria-label="Add" @mousedown.prevent @click="submit">↵</button>
      </div>
      <div class="keys">
        <span><kbd>@</kbd> link note</span>
        <span><kbd>␣-</kbd> relation</span>
        <span><kbd>~30m</kbd> <kbd>@11:00</kbd> after TODO:</span>
        <span><kbd>/now</kbd> <kbd>/done</kbd> timer</span>
        <span><kbd>/wrap</kbd> review</span>
        <span><kbd>Alt+D</kbd> canvas / day</span>
        <span><kbd>Tab</kbd> pick / go to notes</span>
        <span><kbd>Esc</kbd> close</span>
        <span><kbd>/</kbd> back to bar</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bar {
  position: absolute;
  left: 50%;
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  width: min(700px, calc(100% - 32px));
  z-index: 5;
}
.send {
  flex: none;
  min-width: 32px;
  height: 28px;
  border: 1px solid var(--line);
  border-bottom-width: 2px;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font: 12px var(--mono);
  cursor: pointer;
}
.send:hover {
  color: var(--accent);
  border-color: var(--accent);
}
.pop {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  right: 0;
  padding: 4px;
  /* The app is as tall as the visible viewport (viewport.ts), so this stays above the keyboard. */
  max-height: min(50vh, calc(var(--app-height, 100dvh) - 160px));
  overflow: auto;
  overscroll-behavior: contain;
}
.hd {
  font-size: 11px;
  color: var(--muted);
  padding: 4px 9px 2px;
}
.it {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 9px;
  border-radius: 7px;
  cursor: pointer;
}
.it.on {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
}
.txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sub {
  margin-left: auto;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
  background: var(--tone);
}
.dot.dashed {
  background: none;
  border: 1px dashed var(--muted);
}
.mono {
  font-family: var(--mono);
}
.cmd {
  padding: 8px 12px 0 30px;
  font-size: 12px;
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmd.bad {
  color: var(--negative);
}
.in-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
}
.prompt {
  color: var(--accent);
  font-weight: 700;
}
textarea {
  flex: 1;
  align-self: center;
  min-width: 0;
  max-height: 7.5em;
  padding: 0;
  border: 0;
  outline: 0;
  resize: none;
  overflow-y: auto;
  overflow-wrap: anywhere;
  background: transparent;
  color: var(--ink);
  font: 14px/1.5 var(--mono);
  /* Scrolling the text with a finger, even though the page itself never scrolls. */
  touch-action: pan-y;
  overscroll-behavior: contain;
}
.keys {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 0 12px 8px 30px;
  font-size: 11px;
  color: var(--muted);
}
/* Phones: edge to edge, and no keyboard hints on touch screens. */
@media (max-width: 640px) {
  .keys {
    display: none;
  }
  .bar {
    width: calc(100% - 16px);
    bottom: calc(8px + env(safe-area-inset-bottom, 0px));
  }
}
@media (pointer: coarse) {
  .keys {
    display: none;
  }
  .it {
    padding: 10px 9px;
  }
  .send {
    min-width: 44px;
    height: 36px;
  }
}
</style>
