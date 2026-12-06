import {
  applyChain,
  noteById,
  setNoteEstimate,
  setNoteLabels,
  systemContext,
  type Board,
  type BoardId,
  type ChainPlan,
  type ChainResult,
  type Context,
  type Label,
  type TodoRef,
} from '../../domain'
import { BoardNotFoundError, type BoardRepository } from '../../storage'
import type { BoardStore } from './boardStore'

/**
 * Writes to todo notes on any board, not only the open one. A note on the open
 * board changes through the board store, so the canvas and its save status
 * follow. A note on another board is loaded, changed and saved through the
 * repository; those writes run one at a time, so two quick changes to the same
 * board don't overwrite each other.
 *
 * The board store and these writes share a board's file, so they take turns:
 * opening a board waits for the writes to it that are on their way, and a
 * write to the board that is loading waits for it and goes through the store.
 */

/** The part of the board store this needs. */
export type OpenBoard = Pick<BoardStore, 'board' | 'loadState' | 'setNoteLabels' | 'setNoteEstimate'> &
  Partial<Pick<BoardStore, 'addChain' | 'pendingLoad' | 'holdLoads'>>

export function createTodoActions(boards: OpenBoard, repo: BoardRepository, ctx: Context = systemContext) {
  let queue: Promise<unknown> = Promise.resolve()
  /** The last queued write to each board, until it has finished. */
  const writing = new Map<BoardId, Promise<unknown>>()

  const isOpen = (boardId: BoardId) => boards.loadState.value === 'ready' && boards.board.value.id === boardId

  boards.holdLoads?.((boardId) => writing.get(boardId) ?? Promise.resolve())

  /** Runs `write` after every write queued before it, failing or not. */
  function enqueue<T>(write: () => Promise<T>, boardId?: BoardId): Promise<T> {
    const run = queue.then(write, write)
    const settled = run.catch(() => undefined)
    queue = settled
    if (boardId !== undefined) {
      writing.set(boardId, settled)
      void settled.then(() => {
        if (writing.get(boardId) === settled) writing.delete(boardId)
      })
    }
    return run
  }

  /**
   * Applies `edit` to the note's board, wherever it is. Starts right away
   * (the open board changes before this returns) unless that board is loading.
   */
  function edit(ref: TodoRef, onOpen: () => void, apply: (b: Board) => Board): Promise<void> {
    const loading = boards.pendingLoad?.(ref.boardId)
    if (loading) return loading.then(() => edit(ref, onOpen, apply))
    if (isOpen(ref.boardId)) {
      onOpen()
      return Promise.resolve()
    }
    return enqueue(async () => {
      const board = await repo.load(ref.boardId)
      await repo.save(apply(board))
    }, ref.boardId)
  }

  function labelsWith(labels: readonly Label[] | undefined, done: boolean): Label[] {
    const rest = (labels ?? []).filter((l) => l !== 'todo')
    return done ? rest : ['todo', ...rest]
  }

  return {
    /**
     * Marks the note done (removes its TODO label) or open again (puts it
     * back). Throws when the note or its board is gone.
     */
    setDone(ref: TodoRef, done: boolean): Promise<void> {
      const update = (b: Board) => {
        const note = noteById(b, ref.noteId)
        return setNoteLabels(b, ref.noteId, labelsWith(note?.labels, done))
      }
      return edit(
        ref,
        () => {
          const note = noteById(boards.board.value, ref.noteId)
          boards.setNoteLabels(ref.noteId, labelsWith(note?.labels, done))
        },
        update,
      )
    },

    setEstimate(ref: TodoRef, minutes: number | undefined): Promise<void> {
      return edit(
        ref,
        () => boards.setNoteEstimate(ref.noteId, minutes),
        (b) => setNoteEstimate(b, ref.noteId, minutes),
      )
    },

    /**
     * The board as it is now: the open one live, any other one loaded. Null
     * when the board no longer exists.
     */
    async readBoard(boardId: BoardId): Promise<Board | null> {
      const loading = boards.pendingLoad?.(boardId)
      if (loading) await loading
      if (isOpen(boardId)) return boards.board.value
      try {
        return await enqueue(() => repo.load(boardId))
      } catch (e) {
        if (e instanceof BoardNotFoundError) return null
        throw e
      }
    },

    /**
     * Adds a chain to any board. `plan` gets the board as it is right then (so
     * notes are matched against its current text). A board that doesn't exist
     * is made by `create`, or else it is an error. Returns the board after the
     * change.
     */
    async addChainTo(
      boardId: BoardId,
      plan: (b: Board) => ChainPlan,
      create?: () => Board,
    ): Promise<{ board: Board; result: ChainResult }> {
      // A board that is loading takes the chain through the store once it shows.
      const loading = boards.pendingLoad?.(boardId)
      if (loading) await loading
      if (isOpen(boardId) && boards.addChain) {
        const result = boards.addChain(plan(boards.board.value))
        return { board: result.board, result }
      }
      return enqueue(async () => {
        let board: Board
        try {
          board = await repo.load(boardId)
        } catch (e) {
          if (!(e instanceof BoardNotFoundError) || !create) throw e
          board = create()
        }
        const result = applyChain(board, plan(board), ctx)
        await repo.save(result.board)
        return { board: result.board, result }
      }, boardId)
    },

    /** Resolves when every queued write to another board has finished. */
    whenWritten: () => queue.then(() => undefined),
  }
}

export type TodoActions = ReturnType<typeof createTodoActions>
