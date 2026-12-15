import { computed, inject, readonly, ref, shallowRef, watch, type InjectionKey } from 'vue'
import {
  actualMinutes,
  addItem,
  carryOver,
  closeAtEndOfDay,
  createDay,
  DEFAULT_BLOCK_MINUTES,
  DomainError,
  finishItem,
  itemById,
  itemByRef,
  localDate,
  minuteOfDay,
  moveBlock,
  moveRefs,
  nextFreeSlot,
  nextItem,
  planBlock,
  reconcile,
  removeItem,
  reopenItem,
  resizeBlock,
  runningItem,
  setCarry,
  keepRunning,
  splitAtMidnight,
  startItem,
  stopRunning,
  systemContext,
  TODOS_BOARD_ID,
  unplan,
  unwrapDay,
  wrapDay,
  type BoardId,
  type Context,
  type DayPlan,
  type LocalDate,
  type NoteId,
  type NoteState,
  type PlanItem,
  type TodoRef,
} from '../../domain'
import { DayExistsError, RepositoryUnavailableError, type DayRepository, type TodoIndexEntry } from '../../storage'
import type { LoadState, SaveState } from './boardStore'
import type { OpenBoard, TodoActions } from './todoActions'

/**
 * Today's plan and the backlog it is planned from.
 *
 * The plan is one file per date. The first time the app needs today, the
 * store loads it, or creates it by carrying over the most recent earlier day.
 * Every change goes through a pure command in `day.ts` and is saved as the
 * whole file, one save at a time, like the board store.
 *
 * The backlog is every open TODO on every board: the server's index, with the
 * open board's live notes in place of that board's entries. Whenever either
 * changes, the plan is reconciled with it: a todo whose label is gone is done,
 * and one whose note is gone is shown as deleted.
 */

export interface BacklogEntry {
  ref: TodoRef
  text: string
  estimate?: number
  boardName: string
}

export interface BacklogGroup {
  boardId: BoardId
  boardName: string
  entries: BacklogEntry[]
}

export type ItemState = 'open' | 'done' | 'deleted'

/** A todo just typed in the bar, to put on today. */
export interface TypedTodo {
  ref: TodoRef
  text: string
  boardName: string
  /** The note's estimate, which a `~30m` has just set. */
  estimate?: number
  /** From `@11:00`: plan a block there. */
  at?: number
}

const key = (ref: TodoRef) => `${ref.boardId}\u0000${ref.noteId}`
const sameKey = (a: TodoRef, b: TodoRef) => key(a) === key(b)

export function createDayStore(
  repo: DayRepository,
  boards: OpenBoard,
  actions: Pick<TodoActions, 'setDone' | 'setEstimate' | 'readBoard'>,
  ctx: Context = systemContext,
) {
  const plan = shallowRef<DayPlan | null>(null)
  const index = shallowRef<TodoIndexEntry[]>([])
  /** Todos whose note (or board) no longer exists, by `key`. */
  const deleted = shallowRef(new Set<string>())
  const loadState = ref<LoadState | 'idle'>('idle')
  const loadError = ref<string | null>(null)
  const saveState = ref<SaveState>('saved')
  const saveError = ref<string | null>(null)
  /** The last thing that went wrong outside loading and saving, for a toast. */
  const notice = ref<string | null>(null)
  /** Something to read before it goes away, such as the timer stopping at midnight. */
  const alert = ref<string | null>(null)
  /** The todo just finished with ✓, for a moment, so it can be undone. */
  const undoable = shallowRef<{ ref: TodoRef; text: string } | null>(null)
  /** Index entries of todos finished here, so Undo can put them back without a refetch. */
  const finishedEntries = new Map<string, TodoIndexEntry>()

  let saving: Promise<void> | null = null
  let dirty = false
  /** The plan was made here and isn't stored yet: its first save may only create the file. */
  let creating = false
  /** Counts local changes, so a refetch that raced one is dropped. */
  let version = 0
  let loading: Promise<void> | null = null
  /** Yesterday with its timer running, while today's first save may meet a day another device made. */
  let runOverPending: DayPlan | null = null

  const today = (): LocalDate => localDate(new Date(ctx.now()))
  const nowMinute = () => minuteOfDay(new Date(ctx.now()))

  /* ---------- the backlog ---------- */

  const liveBoard = () => (boards.loadState.value === 'ready' ? boards.board.value : null)

  /** Every open todo: the index, with the open board's live notes instead of its stale entries. */
  const openTodos = computed<BacklogEntry[]>(() => {
    const live = liveBoard()
    const fromIndex = index.value
      .filter((e) => e.boardId !== live?.id)
      .map((e) => ({
        ref: { boardId: e.boardId, noteId: e.noteId },
        text: e.text,
        boardName: e.boardName,
        ...(e.estimate ? { estimate: e.estimate } : {}),
      }))
    const fromLive = (live?.notes ?? [])
      .filter((n) => n.labels?.includes('todo'))
      .map((n) => ({
        ref: { boardId: live!.id, noteId: n.id },
        text: n.text,
        boardName: live!.name,
        ...(n.estimate ? { estimate: n.estimate } : {}),
      }))
    return [...fromIndex, ...fromLive]
  })
  const openByKey = computed(() => new Map(openTodos.value.map((e) => [key(e.ref), e])))

  /** Open todos not on today yet, by board: Todos first, then the open board, then by name. */
  const backlog = computed<BacklogGroup[]>(() => {
    const p = plan.value
    const groups = new Map<BoardId, BacklogGroup>()
    for (const e of openTodos.value) {
      if (p && itemByRef(p, e.ref)) continue
      let g = groups.get(e.ref.boardId)
      if (!g) groups.set(e.ref.boardId, (g = { boardId: e.ref.boardId, boardName: e.boardName, entries: [] }))
      g.entries.push(e)
    }
    const rank = (g: BacklogGroup) => (g.boardId === TODOS_BOARD_ID ? 0 : g.boardId === liveBoard()?.id ? 1 : 2)
    return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.boardName.localeCompare(b.boardName))
  })

  const estimateOf = (ref: TodoRef) => openByKey.value.get(key(ref))?.estimate
  const boardNameOf = (ref: TodoRef) =>
    openByKey.value.get(key(ref))?.boardName ?? index.value.find((e) => e.boardId === ref.boardId)?.boardName

  function itemState(item: PlanItem): ItemState {
    if (deleted.value.has(key(item.ref))) return 'deleted'
    return item.doneAt ? 'done' : 'open'
  }

  /* ---------- loading ---------- */

  function failLoad(e: unknown) {
    loadState.value = e instanceof RepositoryUnavailableError ? 'offline' : 'error'
    loadError.value = e instanceof Error ? e.message : String(e)
  }

  /**
   * Today's plan for a date that has no file yet: carried over from the most
   * recent earlier day that has one, or empty.
   */
  async function createToday(date: LocalDate, local: DayPlan | null): Promise<DayPlan> {
    const prevDate = (await repo.listDays()).find((d) => d < date)
    // The plan still on screen may be newer than its stored file (its save failed).
    const ownIsLatest = local && local.date < date && (!prevDate || local.date >= prevDate)
    let prev = ownIsLatest ? local : prevDate ? await repo.loadDay(prevDate) : null
    if (!prev) return createDay(date)
    const left = runningItem(prev)
    if (left && !ownIsLatest) {
      // The app was closed with the timer on: it stopped at the end of that day.
      prev = closeAtEndOfDay(prev)
      alert.value = `The timer on “${left.text}” was still running and stopped at midnight.`
      try {
        await repo.saveDay(prev)
      } catch {
        // Today's carry-over counts it as stopped all the same.
      }
    }
    return carryOver(prev, date, (ref) => openByKey.value.has(key(ref)), ctx)
  }

  /** Loads today (creating it when needed) and the todo index. */
  function load(): Promise<void> {
    if (loading) return loading
    loading = (async () => {
      if (loadState.value !== 'ready') loadState.value = 'loading'
      loadError.value = null
      try {
        const date = today()
        let earlier = plan.value && plan.value.date < date ? plan.value : null
        // The timer ran into the new day with the app open.
        const runOver = earlier && runningItem(earlier) ? earlier : null
        // An earlier day still on screen gets its unsaved changes saved
        // (a failed save is tried once more) before today replaces it, with
        // its timer stopped at its end.
        if (runOver) {
          plan.value = closeAtEndOfDay(runOver)
          version++
          await save()
        } else if (earlier) {
          await (saving ?? Promise.resolve())
          if (saveState.value === 'failed') await save()
        }
        if (earlier) earlier = plan.value
        const [day, todos] = await Promise.all([repo.loadDay(date), repo.todos()])
        index.value = todos
        let next = day ?? (await createToday(date, earlier))
        let split = false
        if (runOver) {
          // It goes on from 00:00, unless the new day was noticed late (the device slept).
          const r = splitAtMidnight(runOver, next, ctx.now())
          next = r.next
          split = r.continued
          if (!r.continued) alert.value = `Timer stopped at midnight: “${runningItem(runOver)!.text}”.`
        }
        plan.value = next
        version++
        if (split && day) await save()
        if (!day) {
          // Stored before anything can change it, so a day another device
          // started meanwhile is taken instead of overwritten.
          creating = true
          runOverPending = split ? runOver : null
          try {
            await save()
          } finally {
            runOverPending = null
          }
        }
        loadState.value = 'ready'
        await reconcileAll()
      } catch (e) {
        failLoad(e)
      } finally {
        loading = null
      }
    })()
    return loading
  }

  /** Loads the first time only; later calls refresh. */
  function ensureLoaded(): Promise<void> {
    return loadState.value === 'idle' ? load() : refresh()
  }

  /**
   * Fetches the plan and the index again, for changes made on another device.
   * A new day loads (and carries over) instead. Local changes that are not
   * saved yet win over the fetched plan.
   */
  async function refresh(): Promise<void> {
    if (loading) return loading
    if (loadState.value !== 'ready' || !plan.value || plan.value.date !== today()) return load()
    // A plan read while a local change is unsaved may not have it yet, even
    // when that save lands before the answer does; so only a refresh that
    // started with everything saved, and saw no change since, is taken.
    const before = version
    const unsaved = () => dirty || saving !== null || saveState.value === 'failed'
    const startedUnsaved = unsaved()
    try {
      const [day, todos] = await Promise.all([repo.loadDay(plan.value.date), repo.todos()])
      index.value = todos
      if (day && version === before && !startedUnsaved && !unsaved()) plan.value = day
      // Ours wins, but a timer another device started is kept.
      else if (day && plan.value?.date === day.date) {
        const merged = keepRunning(plan.value, day, ctx)
        if (merged !== plan.value) change(merged)
      }
    } catch {
      // A refresh that fails changes nothing; the next one may work.
      return
    }
    await reconcileAll()
  }

  /* ---------- reconciling with the notes ---------- */

  /** What the index and the open board say about a todo, when they know. */
  function knownState(ref: TodoRef): { state: NoteState; text?: string } | undefined {
    const open = openByKey.value.get(key(ref))
    if (open) return { state: 'open', text: open.text }
    const live = liveBoard()
    if (live?.id === ref.boardId) {
      const note = live.notes.find((n) => n.id === ref.noteId)
      return note ? { state: 'closed', text: note.text } : { state: 'deleted' }
    }
    return undefined
  }

  /** Applies what is known, marks deleted todos, and saves when the plan changed. */
  function apply(seen: (ref: TodoRef) => { state: NoteState; text?: string } | undefined) {
    const p = plan.value
    if (!p) return
    const gone = new Set(deleted.value)
    for (const i of p.items) {
      const s = seen(i.ref)
      if (s?.state === 'deleted') gone.add(key(i.ref))
      else if (s) gone.delete(key(i.ref))
    }
    if (gone.size !== deleted.value.size || [...gone].some((k) => !deleted.value.has(k))) deleted.value = gone
    let next = reconcile(p, seen, ctx.now())
    // The note of the running todo is gone: its timer stops.
    const running = runningItem(next)
    if (running && gone.has(key(running.ref))) next = stopRunning(next, ctx)
    if (next !== p) change(next)
  }

  /** Reconciles from the index and the open board only; no requests. */
  function reconcileKnown() {
    apply(knownState)
  }

  /**
   * Reconciles every item: what the index and open board don't cover (a todo
   * done or deleted on another board) is looked up on its board. Items that
   * are done already are not.
   */
  async function reconcileAll() {
    const p = plan.value
    if (!p) return
    const looked = new Map<string, { state: NoteState; text?: string }>()
    // A done item stays done here until it is reopened, so it isn't looked up.
    const unknown = p.items.filter((i) => !i.doneAt && !knownState(i.ref))
    for (const boardId of new Set(unknown.map((i) => i.ref.boardId))) {
      try {
        const b = await actions.readBoard(boardId)
        for (const i of unknown.filter((x) => x.ref.boardId === boardId)) {
          const note = b?.notes.find((n) => n.id === i.ref.noteId)
          const open = note?.labels?.includes('todo')
          looked.set(key(i.ref), note ? { state: open ? 'open' : 'closed', text: note.text } : { state: 'deleted' })
        }
      } catch {
        // Unknown for now; left as it is.
      }
    }
    apply((ref) => knownState(ref) ?? looked.get(key(ref)))
  }

  // The open board changes live (the canvas, the editor, the overview).
  watch([() => boards.board.value, () => boards.loadState.value], reconcileKnown)

  /* ---------- saving ---------- */

  function save(): Promise<void> {
    dirty = true
    if (saving) return saving
    saving = (async () => {
      while (dirty) {
        dirty = false
        const snapshot = plan.value
        if (!snapshot) break
        saveState.value = 'saving'
        try {
          if (creating) {
            await repo.saveDay(snapshot, { create: true })
            creating = false
          } else await repo.saveDay(snapshot)
          saveError.value = null
        } catch (e) {
          if (e instanceof DayExistsError && (await adoptExisting(snapshot.date))) continue
          saveState.value = 'failed'
          saveError.value = e instanceof Error ? e.message : String(e)
          dirty = false
          saving = null
          return
        }
      }
      saveState.value = 'saved'
      saving = null
    })()
    return saving
  }

  /**
   * Another device created the day first: shows its plan instead of ours.
   * False when it can't be read, so the save fails and can be retried.
   */
  async function adoptExisting(date: LocalDate): Promise<boolean> {
    creating = false
    let existing: DayPlan | null
    try {
      existing = await repo.loadDay(date)
    } catch {
      creating = true
      return false
    }
    if (!existing) {
      // Gone again: ours is stored after all.
      dirty = true
      return true
    }
    if (plan.value?.date === date) {
      // The timer that ran into this day goes on in the other device's plan.
      const runOver = runOverPending
      runOverPending = null
      let next = existing
      if (runOver) {
        const r = splitAtMidnight(runOver, existing, ctx.now())
        if (r.continued) {
          next = r.next
          dirty = true
        } else alert.value = `Timer stopped at midnight: “${runningItem(runOver)!.text}”.`
      }
      plan.value = next
      version++
    }
    return true
  }

  function change(next: DayPlan) {
    plan.value = next
    version++
    void save()
  }

  /* ---------- commands ---------- */

  /** Runs a command on the plan; a domain error becomes the notice instead of a crash. */
  function run(f: (p: DayPlan) => DayPlan): boolean {
    const p = plan.value
    if (!p) return false
    try {
      const next = f(p)
      if (next !== p) change(next)
      return true
    } catch (e) {
      if (!(e instanceof DomainError)) throw e
      notice.value = e.message
      return false
    }
  }

  /** The plan with the todo on it, and its item. */
  function withItem(p: DayPlan, ref: TodoRef): { p: DayPlan; item: PlanItem } {
    const text = openByKey.value.get(key(ref))?.text ?? itemByRef(p, ref)?.text ?? ''
    const added = addItem(p, ref, text, ctx)
    return { p: added, item: itemByRef(added, ref)! }
  }

  /** A block's length when it is first planned: its own, the note's estimate, or the default. */
  const lengthFor = (item: PlanItem) => item.block?.minutes ?? estimateOf(item.ref) ?? DEFAULT_BLOCK_MINUTES

  function reportAsync(task: Promise<unknown>, what: string) {
    task.catch((e) => (notice.value = `${what}: ${e instanceof Error ? e.message : String(e)}`))
  }


  /* ---------- the timer ---------- */

  const running = computed(() => (plan.value ? runningItem(plan.value) : undefined))
  /** What `/next` would start: open, not running, and its note still there. */
  const upNext = computed(() =>
    plan.value ? nextItem(plan.value, nowMinute(), (i) => itemState(i) === 'open') : undefined,
  )

  /**
   * Today's plan as stored, before a timer command acts on it, so a timer
   * another device started or stopped is seen; or why there is none. Waits
   * for a new day to load, so nothing lands in yesterday's file.
   */
  async function fresh(): Promise<string | null> {
    await ensureLoaded()
    if (plan.value && plan.value.date === today()) return null
    return `Today’s plan isn’t loaded${loadError.value ? `: ${loadError.value}` : ' yet.'}`
  }

  /** Starts a todo's timer, putting it on today first. Null when it started, or why not. */
  function startNow(ref: TodoRef): string | null {
    const p = plan.value
    if (!p) return 'Today’s plan isn’t loaded yet.'
    const onDay = itemByRef(p, ref)
    if (onDay && itemState(onDay) === 'deleted') return `The note of “${onDay.text}” is deleted.`
    if (onDay?.doneAt) return `“${onDay.text}” is done. Undo or reopen it first.`
    try {
      const { p: added, item } = withItem(p, ref)
      const next = startItem(added, item.id, ctx)
      if (next !== p) change(next)
      return null
    } catch (e) {
      if (!(e instanceof DomainError)) throw e
      return e.message
    }
  }

  function stopNow(): string | null {
    if (!running.value) return 'No timer is running.'
    run((p) => stopRunning(p, ctx))
    return null
  }

  /** Todos finished while their timer ran, by `key`: Undo starts it again. */
  const ranWhenFinished = new Set<string>()

  /** Starts a todo's timer again after its finish was undone or failed, unless another one runs. */
  function restart(ref: TodoRef) {
    if (!running.value) startNow(ref)
  }

  async function finishNow(ref: TodoRef, offerUndo: boolean): Promise<string | null> {
    const p = plan.value
    const item = p && itemByRef(p, ref)
    const wasRunning = !!item && running.value?.id === item.id
    if (p && item && !item.doneAt) run((x) => finishItem(x, item.id, ctx))
    const entry = index.value.find((e) => e.boardId === ref.boardId && e.noteId === ref.noteId)
    const text = item?.text ?? openByKey.value.get(key(ref))?.text ?? ''
    try {
      await actions.setDone(ref, true)
    } catch (e) {
      // The note is still open: so is the item, and its timer runs again.
      const now = plan.value && itemByRef(plan.value, ref)
      if (now?.doneAt) run((x) => reopenItem(x, now.id))
      if (wasRunning) restart(ref)
      const why = `Marking it done failed: ${e instanceof Error ? e.message : String(e)}`
      notice.value = why
      return why
    }
    if (entry) finishedEntries.set(key(ref), entry)
    if (wasRunning) ranWhenFinished.add(key(ref))
    else ranWhenFinished.delete(key(ref))
    index.value = index.value.filter((e) => !(e.boardId === ref.boardId && e.noteId === ref.noteId))
    apply((r) => (r.boardId === ref.boardId && r.noteId === ref.noteId ? { state: 'closed' } : knownState(r)))
    if (offerUndo) undoable.value = { ref, text }
    return null
  }

  /** Starts a todo's timer, putting it on today first. Null when it started, or why not. */
  async function start(ref: TodoRef): Promise<string | null> {
    return (await fresh()) ?? startNow(ref)
  }

  async function stop(): Promise<string | null> {
    return (await fresh()) ?? stopNow()
  }

  /**
   * Finishes a todo: its timer stops and its note loses the TODO label,
   * wherever it is. Undo puts the label back (and starts the timer again if
   * it ran). A todo not on today is only marked done on its note.
   */
  async function finish(ref: TodoRef, offerUndo = true): Promise<string | null> {
    return (await fresh()) ?? finishNow(ref, offerUndo)
  }

  /** Opens a finished todo again: the label is back and the item is open. */
  async function reopen(ref: TodoRef): Promise<string | null> {
    if (undoable.value && sameKey(undoable.value.ref, ref)) undoable.value = null
    try {
      await actions.setDone(ref, false)
    } catch (e) {
      const why = `Reopening it failed: ${e instanceof Error ? e.message : String(e)}`
      notice.value = why
      return why
    }
    const entry = finishedEntries.get(key(ref))
    finishedEntries.delete(key(ref))
    if (entry && ref.boardId !== liveBoard()?.id) index.value = [...index.value, entry]
    const item = plan.value && itemByRef(plan.value, ref)
    if (item?.doneAt) run((p) => reopenItem(p, item.id))
    apply((r) => (sameKey(r, ref) ? { state: 'open' } : knownState(r)))
    if (ranWhenFinished.delete(key(ref)) && item && plan.value?.date === today()) restart(ref)
    return null
  }

  /** Stops the timer and starts what comes next. Returns why not, or null. */
  function startNextNow(): string | null {
    const next = upNext.value
    if (!next) {
      if (running.value) stopNow()
      return 'Nothing else is on today.'
    }
    return startNow(next.ref)
  }

  async function startNext(): Promise<string | null> {
    return (await fresh()) ?? startNextNow()
  }

  /** `/done`: finishes the running todo and starts the next one. */
  async function doneAndNext(): Promise<string | null> {
    const notReady = await fresh()
    if (notReady) return notReady
    const r = running.value
    if (!r) return 'No timer is running.'
    // Chosen before finishing, so it is never the todo just finished.
    const next = upNext.value
    const failed = await finishNow(r.ref, true)
    if (failed) return failed
    return next ? startNow(next.ref) : null
  }

  /**
   * The todo `/now query` means: the best match across today's open items
   * and the backlog (whole text, then start, then a word's start, then
   * anywhere); among equal matches today's first, then shorter texts. `@text` names a note on the open
   * board, where `@` looks.
   */
  function findTodo(query: string, note = false): { ref: TodoRef; text: string } | string {
    const q = query.toLowerCase()
    const live = liveBoard()
    if (note && live) {
      const n = live.notes.find((x) => x.text.toLowerCase() === q)
      if (n && !n.labels?.includes('todo')) {
        const onDay = plan.value && itemByRef(plan.value, { boardId: live.id, noteId: n.id })
        if (!onDay) return `“${n.text}” isn’t a todo.`
      }
      if (n) return { ref: { boardId: live.id, noteId: n.id }, text: n.text }
    }
    const score = (text: string) => {
      const t = text.toLowerCase()
      if (t === q) return 0
      if (t.startsWith(q)) return 1
      if (new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) return 2
      return t.includes(q) ? 3 : -1
    }
    const candidates = [
      ...(plan.value?.items ?? []).filter((i) => itemState(i) === 'open').map((i) => ({ ref: i.ref, text: i.text, later: 1 })),
      ...backlog.value.flatMap((g) => g.entries).map((e) => ({ ref: e.ref, text: e.text, later: 2 })),
    ]
    const found = candidates
      .map((x) => ({ x, s: score(x.text) }))
      .filter((m) => m.s >= 0)
      .sort((a, b) => a.s - b.s || a.x.later - b.x.later || a.x.text.length - b.x.text.length)[0]?.x
    if (found) return { ref: found.ref, text: found.text }
    return `No open todo matches “${query}”.`
  }

  /** `/now [query]`: starts the todo named, or the next one. */
  async function startMatching(query: string, note = false): Promise<string | null> {
    const notReady = await fresh()
    if (notReady) return notReady
    if (!query) return startNextNow()
    const found = findTodo(query, note)
    return typeof found === 'string' ? found : startNow(found.ref)
  }

  /* ---------- the end-of-day review ---------- */

  /** Every date that has a file, newest first, as last read. */
  const days = shallowRef<LocalDate[]>([])
  /** An earlier day opened in the review, read-only; null shows today. */
  const viewed = shallowRef<DayPlan | null>(null)
  /** What the review read about notes the index doesn't list (done or deleted ones), by `key`. */
  const noteFacts = shallowRef(new Map<string, { estimate?: number; deleted: boolean }>())

  /**
   * A todo's estimate as the review shows it: the index's or the open
   * board's, or else what was read from its board (a done todo is no longer
   * in the index).
   */
  function reviewEstimateOf(ref: TodoRef): number | undefined {
    const known = estimateOf(ref)
    if (known !== undefined) return known
    const live = liveBoard()
    if (live?.id === ref.boardId) return live.notes.find((n) => n.id === ref.noteId)?.estimate
    return noteFacts.value.get(key(ref))?.estimate
  }

  /** Whether the review shows the todo's note as deleted. */
  function reviewGone(item: PlanItem): boolean {
    return deleted.value.has(key(item.ref)) || !!noteFacts.value.get(key(item.ref))?.deleted
  }

  /** Reads the boards of the todos the index and open board don't cover, for their estimates. */
  async function readNoteFacts(p: DayPlan) {
    const live = liveBoard()?.id
    const unknown = p.items.filter((i) => !openByKey.value.has(key(i.ref)) && i.ref.boardId !== live && !noteFacts.value.has(key(i.ref)))
    if (!unknown.length) return
    const facts = new Map(noteFacts.value)
    for (const boardId of new Set(unknown.map((i) => i.ref.boardId))) {
      try {
        const b = await actions.readBoard(boardId)
        for (const i of unknown.filter((x) => x.ref.boardId === boardId)) {
          const note = b?.notes.find((n) => n.id === i.ref.noteId)
          facts.set(key(i.ref), note ? { ...(note.estimate ? { estimate: note.estimate } : {}), deleted: false } : { deleted: true })
        }
      } catch {
        // Left unknown: the row shows no estimate.
      }
    }
    noteFacts.value = facts
  }

  /** Opens the review on today: lists the days for ‹ › and reads what it needs about the notes. */
  async function openReview(): Promise<void> {
    viewed.value = null
    await ensureLoaded()
    try {
      days.value = await repo.listDays()
    } catch {
      // Without the list, ‹ › only knows today.
    }
    if (plan.value) await readNoteFacts(plan.value)
  }

  /**
   * Shows another day in the review: today's own plan for today, or the
   * stored file of an earlier day, read-only. Returns why it couldn't, or null.
   */
  async function viewDay(date: LocalDate): Promise<string | null> {
    if (!plan.value || date === plan.value.date) {
      viewed.value = null
      return null
    }
    let p: DayPlan | null
    try {
      p = await repo.loadDay(date)
    } catch (e) {
      return `That day couldn’t be read: ${e instanceof Error ? e.message : String(e)}`
    }
    if (!p) return 'There is no plan for that day.'
    viewed.value = p
    await readNoteFacts(p)
    return null
  }

  /** The days ‹ and › go to from the one shown: earlier and later ones that have a file, today last. */
  const reviewNav = computed(() => {
    const shown = viewed.value?.date ?? plan.value?.date
    const todayDate = plan.value?.date
    if (!shown) return { prev: null, next: null }
    const all = [...new Set([...days.value, ...(todayDate ? [todayDate] : [])])].filter((d) => !todayDate || d <= todayDate).sort()
    const i = all.indexOf(shown)
    return { prev: all[i - 1] ?? null, next: i >= 0 ? (all[i + 1] ?? null) : null }
  })

  return {
    plan: computed(() => plan.value),
    backlog,
    loadState: readonly(loadState),
    loadError: readonly(loadError),
    saveState: readonly(saveState),
    saveError: readonly(saveError),
    notice,
    alert,
    undoable,
    running,
    upNext,
    start,
    stop,
    finish,
    reopen,
    /** Today's todos follow their notes to another board. */
    notesMoved(from: BoardId, to: BoardId, moved: ReadonlyMap<NoteId, NoteId>) {
      run((p) => moveRefs(p, from, to, moved))
      void refresh()
    },
    startNext,
    doneAndNext,
    findTodo,
    startMatching,
    /** Minutes tracked on an item at `now`: today's sessions plus earlier days'. */
    trackedMinutes: (item: PlanItem, now: Date) => actualMinutes(item, now.toISOString()) + item.priorMinutes,
    isRunning: (item: PlanItem) => running.value?.id === item.id,
    load,
    ensureLoaded,
    refresh,
    retrySave: save,
    whenSaved: () => saving ?? Promise.resolve(),
    itemState,
    estimateOf,
    boardNameOf,
    nowMinute,

    /* the end-of-day review */
    /** The day the review shows: an earlier one, or today. */
    reviewPlan: computed(() => viewed.value ?? plan.value),
    /** True when the review shows an earlier day, which can't be changed. */
    reviewReadOnly: computed(() => viewed.value !== null),
    reviewNav,
    reviewEstimateOf,
    reviewGone,
    openReview,
    viewDay,
    /** Whether an unfinished todo moves to tomorrow. */
    setCarry(itemId: string, carry: boolean) {
      run((p) => setCarry(p, itemId, carry))
    },
    /** Closes today: the timer stops and the day is marked closed. */
    wrap() {
      run((p) => wrapDay(p, ctx))
    },
    /** Opens a closed day again. */
    unwrap() {
      run((p) => unwrapDay(p))
    },

    /**
     * Puts todos typed in the bar on today, and plans a block for each typed
     * `@time`, as long as its `~estimate` (or the note's, or the default).
     * Loads today first when needed. Returns why it failed, or null.
     */
    async addTyped(todos: TypedTodo[]): Promise<string | null> {
      if (!todos.length) return null
      await ensureLoaded()
      if (!plan.value) return `Today’s plan isn’t loaded${loadError.value ? `: ${loadError.value}` : '.'}`
      // The index learns about them now, so the backlog and lengths don't wait for a refresh.
      const live = liveBoard()?.id
      const fresh = todos.filter((t) => t.ref.boardId !== live)
      if (fresh.length) {
        const keys = new Set(fresh.map((t) => key(t.ref)))
        index.value = [
          ...index.value.filter((e) => !keys.has(key({ boardId: e.boardId, noteId: e.noteId }))),
          ...fresh.map((t) => ({
            boardId: t.ref.boardId,
            boardName: t.boardName,
            noteId: t.ref.noteId,
            text: t.text,
            ...(t.estimate !== undefined ? { estimate: t.estimate } : {}),
            createdAt: ctx.now(),
          })),
        ]
      }
      let failed: string | null = null
      const p0 = plan.value
      try {
        let p = p0
        for (const t of todos) {
          const { p: added, item } = withItem(p, t.ref)
          p = added
          if (t.at !== undefined) {
            const minutes = t.estimate ?? estimateOf(t.ref) ?? item.block?.minutes ?? DEFAULT_BLOCK_MINUTES
            p = planBlock(p, item.id, t.at, minutes)
          }
        }
        if (p !== p0) change(p)
      } catch (e) {
        if (!(e instanceof DomainError)) throw e
        failed = e.message
      }
      return failed
    },

    /** Puts a todo on today, unplanned. */
    addToday(ref: TodoRef) {
      run((p) => withItem(p, ref).p)
    },
    /** Plans a todo (adding it to today) at `start`, at its block's or estimate's length. */
    planAt(ref: TodoRef, start: number) {
      run((p) => {
        const { p: added, item } = withItem(p, ref)
        return planBlock(added, item.id, start, lengthFor(item))
      })
    },
    /** Plans a todo in the first free slot from now on. False when the day is full. */
    planNext(ref: TodoRef): boolean {
      let fitted = true
      run((p) => {
        const { p: added, item } = withItem(p, ref)
        const minutes = lengthFor(item)
        const start = nextFreeSlot(added, minutes, nowMinute())
        if (start === null) {
          fitted = false
          notice.value = 'There is no free slot left today.'
          return p
        }
        return planBlock(added, item.id, start, minutes)
      })
      return fitted
    },
    move(itemId: string, start: number) {
      run((p) => moveBlock(p, itemId, start))
    },
    /** Changes a block's length; a todo without an estimate takes it as its estimate. */
    resize(itemId: string, minutes: number) {
      const ok = run((p) => resizeBlock(p, itemId, minutes))
      const item = plan.value && itemById(plan.value, itemId)
      if (!ok || !item?.block || estimateOf(item.ref) !== undefined || itemState(item) !== 'open') return
      const length = item.block.minutes
      index.value = index.value.map((e) =>
        e.boardId === item.ref.boardId && e.noteId === item.ref.noteId ? { ...e, estimate: length } : e,
      )
      reportAsync(actions.setEstimate(item.ref, length), 'Saving the estimate failed')
    },
    /** Makes a block longer (the reminder's +15m), leaving the todo's estimate alone. */
    extend(itemId: string, minutes: number) {
      run((p) => {
        const block = itemById(p, itemId)?.block
        return block ? resizeBlock(p, itemId, block.minutes + minutes) : p
      })
    },
    unplan(itemId: string) {
      run((p) => unplan(p, itemId))
    },
    remove(itemId: string) {
      run((p) => removeItem(p, itemId))
    },
    /** ✓: finishes a todo (stopping its timer), wherever its note is, with Undo. */
    markDone: (ref: TodoRef) => finish(ref),
  }
}

export type DayStore = ReturnType<typeof createDayStore>

export const DAY_STORE: InjectionKey<DayStore> = Symbol('dayStore')

export function useDayStore(): DayStore {
  const store = inject(DAY_STORE)
  if (!store) throw new Error('No day store provided')
  return store
}
