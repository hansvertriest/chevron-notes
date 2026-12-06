import { computed, inject, readonly, ref, shallowRef, watch, type InjectionKey } from 'vue'
import {
  addItem,
  carryOver,
  createDay,
  DEFAULT_BLOCK_MINUTES,
  DomainError,
  itemById,
  itemByRef,
  localDate,
  minuteOfDay,
  moveBlock,
  nextFreeSlot,
  planBlock,
  reconcile,
  removeItem,
  resizeBlock,
  systemContext,
  TODOS_BOARD_ID,
  unplan,
  type BoardId,
  type Context,
  type DayPlan,
  type LocalDate,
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

  let saving: Promise<void> | null = null
  let dirty = false
  /** The plan was made here and isn't stored yet: its first save may only create the file. */
  let creating = false
  /** Counts local changes, so a refetch that raced one is dropped. */
  let version = 0
  let loading: Promise<void> | null = null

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
    const prev = ownIsLatest ? local : prevDate ? await repo.loadDay(prevDate) : null
    if (!prev) return createDay(date)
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
        const earlier = plan.value && plan.value.date < date ? plan.value : null
        // An earlier day still on screen gets its unsaved changes saved
        // (a failed save is tried once more) before today replaces it.
        if (earlier) {
          await (saving ?? Promise.resolve())
          if (saveState.value === 'failed') await save()
        }
        const [day, todos] = await Promise.all([repo.loadDay(date), repo.todos()])
        index.value = todos
        plan.value = day ?? (await createToday(date, earlier))
        version++
        if (!day) {
          // Stored before anything can change it, so a day another device
          // started meanwhile is taken instead of overwritten.
          creating = true
          await save()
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
    const next = reconcile(p, seen, ctx.now())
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
      plan.value = existing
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

  return {
    plan: computed(() => plan.value),
    backlog,
    loadState: readonly(loadState),
    loadError: readonly(loadError),
    saveState: readonly(saveState),
    saveError: readonly(saveError),
    notice,
    load,
    ensureLoaded,
    refresh,
    retrySave: save,
    whenSaved: () => saving ?? Promise.resolve(),
    itemState,
    estimateOf,
    boardNameOf,
    nowMinute,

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
    unplan(itemId: string) {
      run((p) => unplan(p, itemId))
    },
    remove(itemId: string) {
      run((p) => removeItem(p, itemId))
    },
    /** Finishes a todo by removing its TODO label, wherever its note is. */
    async markDone(ref: TodoRef) {
      try {
        await actions.setDone(ref, true)
      } catch (e) {
        notice.value = `Marking it done failed: ${e instanceof Error ? e.message : String(e)}`
        return
      }
      index.value = index.value.filter((e) => !(e.boardId === ref.boardId && e.noteId === ref.noteId))
      apply((r) => (r.boardId === ref.boardId && r.noteId === ref.noteId ? { state: 'closed' } : knownState(r)))
    },
  }
}

export type DayStore = ReturnType<typeof createDayStore>

export const DAY_STORE: InjectionKey<DayStore> = Symbol('dayStore')

export function useDayStore(): DayStore {
  const store = inject(DAY_STORE)
  if (!store) throw new Error('No day store provided')
  return store
}
