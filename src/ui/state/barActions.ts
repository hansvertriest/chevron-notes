import { shallowRef } from 'vue'
import {
  createBoard,
  DomainError,
  systemContext,
  TODOS_BOARD_ID,
  TODOS_BOARD_NAME,
  type Board,
  type BoardId,
  type ChainResult,
  type Context,
} from '../../domain'
import {
  commandQuery,
  parseChain,
  parseCommand,
  resolveChain,
  type Command,
  type ResolvedChain,
  type ResolvedNode,
} from '../../parser'
import type { BoardStore } from './boardStore'
import type { DayStore, TypedTodo } from './dayStore'
import type { TodoActions } from './todoActions'

/**
 * Where what is typed in the bar goes, and what it adds to today.
 *
 * On the canvas a chain goes to the open board, as it always has. In the Day
 * view a chain without an `@` link has no board of its own, so it goes to the
 * Todos board (made the first time it is needed); one with an `@` link goes to
 * the open board, the last one shown on the canvas, which is where `@` looks.
 *
 * A `TODO:` node joins today when it has a `~estimate` or an `@time`, or when
 * it was typed in the Day view. An `@time` also plans its block.
 *
 * In the Day view a chain typed without `TODO:` is a todo anyway: its first
 * node gets the label (see `dayInput`).
 */

export type BarView = 'canvas' | 'day'

export interface BarTarget {
  boardId: BoardId
  boardName: string
  /** True when it goes to the Todos board because the chain has no board of its own. */
  standalone: boolean
}

export interface BarSubmitted {
  result: ChainResult
  target: BarTarget
  /** The chain was added, but putting it on today failed: why. */
  warning: string | null
}

/** A `TODO:` node that joins today, given where it was typed. */
export function joinsToday(node: ResolvedNode, view: BarView): boolean {
  if (!node.labels.includes('todo')) return false
  return view === 'day' || node.plan?.estimate !== undefined || node.plan?.at !== undefined
}

/**
 * The input as it is resolved, given where it was typed. In the Day view a
 * chain with no `TODO:` anywhere reads as if its first node had one, so it
 * lands on Todos and joins today (and `~30m @11:00` work after it). With an
 * `@` link in the chain only a new first node becomes the todo: one that is
 * already a note on the board, or an `@reference`, is left as it is.
 */
export function dayInput(board: Board, input: string, view: BarView): string {
  if (view !== 'day' || parseCommand(input)) return input
  const nodes = parseChain(input).filter((s) => s.kind === 'node')
  const first = nodes[0]
  if (!first?.text || first.ref || nodes.some((n) => n.labels.includes('todo'))) return input
  const typed = `TODO: ${input.trimStart()}`
  if (!nodes.some((n) => n.ref)) return typed
  const head = resolveChain(board, typed).parts[0]
  return head?.kind === 'node' && head.status === 'new' ? typed : input
}

/** What a bar command did: why it failed, and which screen the app should show. */
export interface CommandOutcome {
  error: string | null
  open?: 'day' | 'review'
}

export function createBarActions(
  boards: Pick<BoardStore, 'board' | 'loadState' | 'knowBoard'>,
  day: Pick<DayStore, 'addTyped' | 'ensureLoaded' | 'plan' | 'loadError' | 'startMatching' | 'stop' | 'startNext' | 'doneAndNext'>,
  actions: Pick<TodoActions, 'addChainTo' | 'readBoard'>,
  ctx: Context = systemContext,
) {
  /** The Todos board as last seen, to preview chains against it; null until read or when it doesn't exist yet. */
  const todosBoard = shallowRef<Board | null>(null)

  const emptyTodos = (): Board => ({ ...createBoard(ctx, TODOS_BOARD_NAME), id: TODOS_BOARD_ID })

  function target(input: string, view: BarView): BarTarget {
    const open = boards.board.value
    const linked = parseChain(input).some((s) => s.kind === 'node' && s.ref)
    if (view !== 'day' || linked || open.id === TODOS_BOARD_ID)
      return { boardId: open.id, boardName: open.name, standalone: false }
    return { boardId: TODOS_BOARD_ID, boardName: todosBoard.value?.name ?? TODOS_BOARD_NAME, standalone: true }
  }

  /** The Todos board the preview assumes before it has been read; made once, so ids stay the same. */
  let emptyPreview: Board | null = null

  /** The board a chain is previewed and resolved against. Reads only: it runs inside computeds. */
  function boardFor(t: BarTarget): Board {
    if (t.boardId === boards.board.value.id) return boards.board.value
    return todosBoard.value ?? (emptyPreview ??= emptyTodos())
  }

  /** The chain as it will be added, resolved against `board`. */
  function resolve(board: Board, input: string, view: BarView): ResolvedChain {
    return resolveChain(board, dayInput(board, input, view))
  }

  /** Reads the Todos board for the preview, when the Day view opens. */
  async function loadTodosBoard() {
    try {
      const b = await actions.readBoard(TODOS_BOARD_ID)
      todosBoard.value = b ?? null
    } catch {
      // The preview then assumes an empty board; the submit reads it again.
    }
  }

  /**
   * Adds a chain that resolved without errors. The chain is resolved again
   * against the board as it is when written, which may differ from the preview
   * when it isn't the open board.
   */
  async function submit(input: string, view: BarView): Promise<BarSubmitted> {
    const t = target(input, view)
    let resolved: ResolvedChain | null = null
    const { board, result } = await actions.addChainTo(
      t.boardId,
      (b) => {
        resolved = resolve(b, input, view)
        if (resolved.errors[0]) throw new DomainError(resolved.errors[0])
        const unknown = resolved.unknownNames[0]
        if (unknown)
          throw new DomainError(`The ${b.name} board has no “${unknown}” relation yet: define it there on the canvas first.`)
        return resolved.plan!
      },
      emptyTodos,
    )
    if (t.standalone) {
      todosBoard.value = board
      boards.knowBoard(board)
    }
    const nodes = resolved!.parts.filter((p): p is ResolvedNode => p.kind === 'node')
    const seen = new Set<string>()
    const todos: TypedTodo[] = []
    nodes.forEach((n, i) => {
      const noteId = result.nodeIds[i]
      if (!noteId || !joinsToday(n, view) || seen.has(noteId)) return
      seen.add(noteId)
      const note = board.notes.find((x) => x.id === noteId)
      todos.push({
        ref: { boardId: board.id, noteId },
        text: note?.text ?? n.text,
        boardName: board.name,
        ...(note?.estimate !== undefined ? { estimate: note.estimate } : {}),
        ...(n.plan?.at !== undefined ? { at: n.plan.at } : {}),
      })
    })
    const failed = await day.addTyped(todos)
    return { result, target: { ...t, boardName: board.name }, warning: failed && `Added, but not to today: ${failed}` }
  }

  /**
   * Runs a bar command. `/now`, `/stop`, `/next` and `/done` work on today's
   * timer, loading today first when needed; `/today` and `/wrap` only say
   * where to go.
   */
  async function command(cmd: Command): Promise<CommandOutcome> {
    if (cmd.name === 'today') return { error: null, open: 'day' }
    if (cmd.name === 'wrap') return { error: null, open: 'review' }
    await day.ensureLoaded()
    if (!day.plan.value) return { error: `Today’s plan isn’t loaded${day.loadError.value ? `: ${day.loadError.value}` : '.'}` }
    if (cmd.name === 'now') {
      const { query, note } = commandQuery(cmd.arg)
      return { error: day.startMatching(query, note) }
    }
    if (cmd.name === 'stop') return { error: day.stop() }
    if (cmd.name === 'next') return { error: day.startNext() }
    return { error: await day.doneAndNext() }
  }

  return { todosBoard, target, boardFor, resolve, loadTodosBoard, submit, command }
}

export type BarActions = ReturnType<typeof createBarActions>
