import { emptyLinks, type Board, type BoardId, type CrossLinks, type DayPlan, type LocalDate } from '../../domain'
import {
  BoardNotFoundError,
  DayExistsError,
  type BoardRepository,
  type DayRepository,
  type SaveDayOptions,
  type TodoIndexEntry,
} from '../../storage'

/** In-memory repositories for the store tests. */

/** A promise you resolve by hand, to hold a fake request until a test lets it go. */
export function gate(): { promise: Promise<void>; open(): void } {
  let open!: () => void
  const promise = new Promise<void>((r) => (open = r))
  return { promise, open }
}

export class FakeBoardRepo implements BoardRepository {
  stored = new Map<BoardId, Board>()
  saves = 0
  /** While set, a load returns what was stored when it was called, but only once this resolves. */
  loadGate: Promise<void> | null = null
  /** While set, a save is stored only once this resolves. */
  saveGate: Promise<void> | null = null
  async list() {
    return [...this.stored.values()].reverse().map((b) => ({ id: b.id, name: b.name, updatedAt: '' }))
  }
  async load(id: BoardId) {
    const b = this.stored.get(id)
    const held = this.loadGate
    if (held) await held
    if (!b) throw new BoardNotFoundError('gone')
    return b
  }
  async save(b: Board) {
    this.saves++
    const held = this.saveGate
    await (held ?? Promise.resolve())
    this.stored.delete(b.id)
    this.stored.set(b.id, b)
  }
  async delete(id: BoardId) {
    this.stored.delete(id)
  }
  links: CrossLinks = emptyLinks()
  async loadLinks() {
    return this.links
  }
  async saveLinks(links: CrossLinks) {
    this.links = links
  }
}

/** Days in memory, with a todo index read from a board repository, as the server does. */
export class FakeDayRepo implements DayRepository {
  days = new Map<LocalDate, DayPlan>()
  saves: DayPlan[] = []
  failSaves = false
  /** While set, a load returns the day as it was when it was called, but only once this resolves. */
  loadGate: Promise<void> | null = null
  /** While set, a save is stored only once this resolves. */
  saveGate: Promise<void> | null = null
  constructor(private readonly boards: FakeBoardRepo) {}
  async listDays() {
    return [...this.days.keys()].sort().reverse()
  }
  async loadDay(date: LocalDate) {
    const day = this.days.get(date) ?? null
    const held = this.loadGate
    if (held) await held
    return day
  }
  async saveDay(plan: DayPlan, options?: SaveDayOptions) {
    const held = this.saveGate
    await (held ?? Promise.resolve())
    if (this.failSaves) throw new Error('disk full')
    if (options?.create && this.days.has(plan.date)) throw new DayExistsError(plan.date)
    this.saves.push(plan)
    this.days.set(plan.date, plan)
  }
  async todos(): Promise<TodoIndexEntry[]> {
    return [...this.boards.stored.values()].flatMap((b) =>
      b.notes
        .filter((n) => n.labels?.includes('todo'))
        .map((n) => ({
          boardId: b.id,
          boardName: b.name,
          noteId: n.id,
          text: n.text,
          ...(n.estimate ? { estimate: n.estimate } : {}),
          createdAt: n.createdAt,
        })),
    )
  }
}
