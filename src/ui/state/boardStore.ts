import { computed, inject, readonly, ref, shallowRef, type InjectionKey } from 'vue'
import {
  addRelationType,
  applyChain,
  createBoard,
  createInbox,
  DomainError,
  INBOX_ID,
  isInbox,
  addCrossLink,
  emptyLinks,
  linksOfNote,
  linksOnBoard,
  graphOf,
  moveNotes,
  otherEnd,
  relationTypeById,
  removeCrossLink,
  removeLinksOfBoard,
  removeLinksOfNote,
  splitLabels,
  typeOf,
  type CrossLink,
  type CrossLinks,
  type NoteRef,
  renameBoard,
  deleteNote,
  deleteRelation,
  reorderNote,
  setNoteEstimate,
  setNoteLabels,
  setRelationType,
  swapRelation,
  systemContext,
  updateNoteText,
  type Board,
  type BoardId,
  type ChainPlan,
  type ChainResult,
  type Context,
  type Label,
  type NoteId,
  type RelationId,
  type RelationType,
  type RelationTypeDraft,
  type RelationTypeId,
} from '../../domain'
import { BoardNotFoundError, RepositoryUnavailableError, type BoardRepository, type BoardSummary } from '../../storage'

/**
 * The app's state: the list of boards, the open board, whether it loaded, and
 * whether it is saved. Every change goes through a domain command and is then
 * saved as a whole board. Saves run one at a time; changes made during a save
 * are saved right after it. Switching boards waits for the open board's save.
 */

export type LoadState = 'loading' | 'ready' | 'offline' | 'error'
export type SaveState = 'saved' | 'saving' | 'failed'

export function createBoardStore(repo: BoardRepository, ctx: Context = systemContext) {
  const board = shallowRef<Board>(createBoard(ctx))
  const boards = shallowRef<BoardSummary[]>([])
  const lastSaved = shallowRef<Board | null>(null)
  const loadState = ref<LoadState>('loading')
  const loadError = ref<string | null>(null)
  const saveState = ref<SaveState>('saved')
  const saveError = ref<string | null>(null)
  /** Notes on the Inbox board, wherever you are. */
  const inboxCount = ref(0)
  /** Every cross-board link, saved as one file of its own. */
  const links = shallowRef<CrossLinks>(emptyLinks())
  /** Other boards as last loaded, for the notes cross-board links point to. */
  const others = shallowRef(new Map<BoardId, Board>())
  let linksSaving: Promise<void> = Promise.resolve()

  let saving: Promise<void> | null = null
  let dirty = false
  /** The board being loaded, until it shows (or fails to). */
  let loading: { id: BoardId; done: Promise<void> } | null = null
  /** What a load waits for first: writes to that board made elsewhere (`todoActions`). */
  let beforeLoad: (id: BoardId) => Promise<unknown> = () => Promise.resolve()
  let afterMove: (from: BoardId, to: BoardId, moved: ReadonlyMap<NoteId, NoteId>) => void = () => undefined

  /** Notes that exist here but not in the last saved board. */
  const unsavedNoteIds = computed(() => {
    const saved = new Set(lastSaved.value?.notes.map((n) => n.id))
    return new Set(board.value.notes.filter((n) => !saved.has(n.id)).map((n) => n.id))
  })

  function remember(b: Board) {
    others.value = new Map(others.value).set(b.id, b)
  }

  /** A board for reading its notes: the open one, a cached one, or loaded. */
  async function boardFor(id: BoardId): Promise<Board> {
    if (id === board.value.id) return board.value
    const hit = others.value.get(id)
    if (hit) return hit
    const b = await repo.load(id)
    remember(b)
    return b
  }

  /** Loads the boards the open board's cross-board links point to. */
  async function loadLinkedBoards() {
    const id = board.value.id
    const ids = new Set(linksOnBoard(links.value, id).map((l) => otherEnd(l, id).boardId))
    for (const other of ids) {
      if (others.value.has(other)) continue
      try {
        await boardFor(other)
      } catch (e) {
        // A board that is gone just shows its links as missing.
        if (!(e instanceof BoardNotFoundError)) console.error(e)
      }
    }
  }

  /** Saves the links; saves run one after the other, in order. */
  function setLinks(next: CrossLinks): Promise<void> {
    links.value = next
    const run = async () => {
      saveState.value = 'saving'
      try {
        await repo.saveLinks(next)
        if (!saving) saveState.value = 'saved'
      } catch (e) {
        saveState.value = 'failed'
        saveError.value = e instanceof Error ? e.message : String(e)
        throw e
      }
    }
    linksSaving = linksSaving.then(run, run)
    return linksSaving
  }

  /** Shows a board that is now loaded or new. */
  function show(b: Board, saved: boolean) {
    remember(b)
    board.value = b
    lastSaved.value = saved ? b : null
    saveState.value = 'saved'
    saveError.value = null
    loadState.value = 'ready'
  }

  function failLoad(e: unknown) {
    loadState.value = e instanceof RepositoryUnavailableError ? 'offline' : 'error'
    loadError.value = e instanceof Error ? e.message : String(e)
  }

  /** Keeps the list entry of the open board in step with it. */
  function touchSummary(b: Board) {
    const entry = { id: b.id, name: b.name, updatedAt: ctx.now() }
    boards.value = [entry, ...boards.value.filter((s) => s.id !== b.id)]
    if (isInbox(b)) inboxCount.value = b.notes.length
  }

  /** The board to open when none is asked for: the most recent topic board, else the Inbox. */
  const latestTopic = () => boards.value.find((s) => !isInbox(s.id))?.id ?? INBOX_ID

  /** The Inbox board as stored; created and stored when it doesn't exist yet. */
  async function loadInbox(): Promise<Board> {
    try {
      return await repo.load(INBOX_ID)
    } catch (e) {
      if (!(e instanceof BoardNotFoundError)) throw e
      const inbox = createInbox(ctx)
      await repo.save(inbox)
      return inbox
    }
  }

  /** Loads and shows a board, after any write to it that is on its way. */
  function loadAndShow(id: BoardId): Promise<void> {
    const done = (async () => {
      await beforeLoad(id).catch(() => undefined)
      show(await repo.load(id), true)
    })()
    const entry = { id, done: done.catch(() => undefined) }
    loading = entry
    void entry.done.then(() => {
      if (loading === entry) loading = null
    })
    return done
  }

  /**
   * Makes sure the Inbox board exists, loads the board list and opens
   * `preferredId` when it exists, else the Inbox, which is the home page.
   */
  async function load(preferredId?: BoardId | null) {
    loadState.value = 'loading'
    loadError.value = null
    try {
      links.value = await repo.loadLinks()
      const inbox = await loadInbox()
      inboxCount.value = inbox.notes.length
      boards.value = await repo.list()
      if (!boards.value.some((s) => s.id === INBOX_ID)) boards.value = [...boards.value, { id: INBOX_ID, name: inbox.name, updatedAt: ctx.now() }]
      const id = boards.value.find((s) => s.id === preferredId)?.id ?? INBOX_ID
      if (id === INBOX_ID) show(inbox, true)
      else await loadAndShow(id)
      void loadLinkedBoards()
    } catch (e) {
      failLoad(e)
    }
  }

  /**
   * Waits for the open board's save. False when it failed: switching away
   * would drop those changes, so the switch doesn't happen.
   */
  async function settle(): Promise<boolean> {
    await (saving ?? Promise.resolve())
    return saveState.value !== 'failed'
  }

  async function open(id: BoardId): Promise<boolean> {
    if (id === board.value.id && loadState.value === 'ready') return true
    if (!(await settle())) return false
    loadState.value = 'loading'
    loadError.value = null
    try {
      await loadAndShow(id)
      void loadLinkedBoards()
    } catch (e) {
      if (e instanceof BoardNotFoundError) boards.value = boards.value.filter((s) => s.id !== id)
      failLoad(e)
    }
    return true
  }

  /** Starts a new board, saves it right away so it shows up everywhere, and opens it. */
  async function newBoard(name: string): Promise<boolean> {
    const b = renameBoard(createBoard(ctx), name)
    if (!(await settle())) return false
    show(b, false)
    touchSummary(b)
    void save()
    return true
  }

  /** Deletes the open board and opens the next most recent one, or a new one. */
  async function deleteOpenBoard() {
    const id = board.value.id
    if (isInbox(id)) throw new DomainError('The Inbox can’t be deleted.')
    await (saving ?? Promise.resolve())
    try {
      await repo.delete(id)
    } catch (e) {
      saveState.value = 'failed'
      saveError.value = e instanceof Error ? e.message : String(e)
      return
    }
    boards.value = boards.value.filter((s) => s.id !== id)
    const others2 = new Map(others.value)
    others2.delete(id)
    others.value = others2
    if (linksOnBoard(links.value, id).length) void setLinks(removeLinksOfBoard(links.value, id))
    await open(latestTopic())
  }

  /**
   * Quick capture: one note, with `TODO:` and `?` read as labels, onto the
   * Inbox board, whichever board is open. Returns the note's id.
   */
  async function capture(raw: string): Promise<NoteId> {
    const { text, labels } = splitLabels(raw)
    const plan: ChainPlan = { nodes: [{ kind: 'new', text, labels }], links: [] }
    if (isInbox(board.value)) {
      const r = applyChain(board.value, plan, ctx)
      change(r.board)
      return r.chainNoteIds[0]!
    }
    const r = applyChain(await repo.load(INBOX_ID), plan, ctx)
    await repo.save(r.board)
    remember(r.board)
    touchSummary(r.board)
    // Keep the open board first in the list.
    touchSummary(board.value)
    return r.chainNoteIds[0]!
  }

  /**
   * Moves a note from the open board to another one. Its relations become
   * cross-board links (see `moveNotes`). With `wholeGraph` the note's whole
   * graph on this board goes along. Saved in an order that never loses
   * anything: the target, then the links, then this board. Returns how many
   * relations became cross-board links.
   */
  async function moveNoteTo(id: NoteId, targetId: BoardId, wholeGraph = false): Promise<number> {
    if (!(await settle())) throw new DomainError('This board isn’t saved yet. Retry the save first.')
    const target = await repo.load(targetId)
    const ids = wholeGraph ? graphOf(board.value, id) : [id]
    const r = moveNotes(board.value, target, ids, links.value, ctx)
    await repo.save(r.target)
    remember(r.target)
    touchSummary(r.target)
    await setLinks(r.links)
    change(r.source)
    afterMove(r.source.id, r.target.id, r.moved)
    return r.linked
  }

  /* ---------- cross-board links ---------- */

  /** The open board's cross-board links, each with what is known of its far end. */
  const crossLinks = computed(() => {
    const b = board.value
    return linksOnBoard(links.value, b.id).flatMap((link) => {
      const fromHere = link.from.boardId === b.id
      const here = fromHere ? link.from : link.to
      if (!b.notes.some((n) => n.id === here.noteId)) return []
      const far = otherEnd(link, b.id)
      const farBoard = others.value.get(far.boardId)
      const farNote = farBoard?.notes.find((n) => n.id === far.noteId)
      return [
        {
          link,
          noteId: here.noteId,
          fromHere,
          far,
          boardName: farBoard?.name ?? boards.value.find((s) => s.id === far.boardId)?.name ?? '…',
          /** Null while the far board loads, or when its note is gone. */
          text: farNote?.text ?? null,
          loaded: !!farBoard,
        },
      ]
    })
  })

  /**
   * Links a note on the open board to a note on another board, with one of
   * this board's relation types (`canonical` false: the inverse name).
   */
  async function linkAcross(noteId: NoteId, far: NoteRef, typeId: string, canonical: boolean): Promise<CrossLink | null> {
    const type = relationTypeById(board.value, typeId)
    if (!type) throw new DomainError('Unknown relation type.')
    const here = { boardId: board.value.id, noteId }
    const r = addCrossLink(links.value, here, far, typeOf(type), canonical, ctx)
    if (r.link) await setLinks(r.links)
    return r.link
  }

  function unlinkAcross(id: string): Promise<void> {
    return setLinks(removeCrossLink(links.value, id))
  }

  function save(): Promise<void> {
    dirty = true
    if (saving) return saving
    saving = (async () => {
      while (dirty) {
        dirty = false
        const snapshot = board.value
        saveState.value = 'saving'
        try {
          await repo.save(snapshot)
          lastSaved.value = snapshot
          saveError.value = null
        } catch (e) {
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

  function change(next: Board) {
    remember(next)
    board.value = next
    touchSummary(next)
    void save()
  }

  return {
    board: computed(() => board.value),
    boards: computed(() => boards.value),
    loadState: readonly(loadState),
    loadError: readonly(loadError),
    saveState: readonly(saveState),
    saveError: readonly(saveError),
    unsavedNoteIds,
    load,
    open,
    inboxCount: readonly(inboxCount),
    newBoard,
    deleteOpenBoard,
    capture,
    moveNoteTo,
    links: computed(() => links.value),
    crossLinks,
    boardFor,
    linkAcross,
    unlinkAcross,
    /** Resolves when the links are saved. */
    whenLinksSaved: () => linksSaving.catch(() => {}),
    renameBoard(name: string) {
      change(renameBoard(board.value, name))
    },
    retrySave: save,
    /** Lists a board that was just saved elsewhere (the Todos board, made from the Day view). */
    knowBoard(b: Board) {
      if (!boards.value.some((s) => s.id === b.id)) boards.value = [{ id: b.id, name: b.name, updatedAt: ctx.now() }, ...boards.value]
    },
    /** Resolves once the board now loading has shown; null when that board isn't loading. */
    pendingLoad: (id: BoardId): Promise<void> | null => (loading?.id === id ? loading.done : null),
    /** Makes every load of a board wait for `gate(id)` first. */
    holdLoads(gate: (id: BoardId) => Promise<unknown>) {
      beforeLoad = gate
    },
    /** Calls `f` after notes moved to another board, with where each one went. */
    onMove(f: typeof afterMove) {
      afterMove = f
    },
    /** Resolves when no save is running. */
    whenSaved: () => saving ?? Promise.resolve(),

    addChain(plan: ChainPlan): ChainResult {
      const result = applyChain(board.value, plan, ctx)
      change(result.board)
      return result
    },
    defineRelationType(draft: RelationTypeDraft): RelationType {
      const result = addRelationType(board.value, draft, ctx)
      change(result.board)
      return result.type
    },
    /** Text and labels together, as one change. */
    editNote(id: NoteId, text: string, labels: Label[]) {
      change(setNoteLabels(updateNoteText(board.value, id, text), id, labels))
    },
    setNoteLabels(id: NoteId, labels: Label[]) {
      change(setNoteLabels(board.value, id, labels))
    },
    reorderNote(id: NoteId, beside: NoteId, after: boolean) {
      change(reorderNote(board.value, id, beside, after))
    },
    setNoteEstimate(id: NoteId, minutes: number | undefined) {
      change(setNoteEstimate(board.value, id, minutes))
    },
    deleteNote(id: NoteId) {
      const ref = { boardId: board.value.id, noteId: id }
      if (linksOfNote(links.value, ref).length) void setLinks(removeLinksOfNote(links.value, ref))
      change(deleteNote(board.value, id))
    },
    setRelationType(id: RelationId, typeId: RelationTypeId) {
      change(setRelationType(board.value, id, typeId))
    },
    swapRelation(id: RelationId) {
      change(swapRelation(board.value, id))
    },
    deleteRelation(id: RelationId) {
      change(deleteRelation(board.value, id))
    },
  }
}

export type BoardStore = ReturnType<typeof createBoardStore>

export const BOARD_STORE: InjectionKey<BoardStore> = Symbol('boardStore')

export function useBoardStore(): BoardStore {
  const store = inject(BOARD_STORE)
  if (!store) throw new Error('No board store provided')
  return store
}
