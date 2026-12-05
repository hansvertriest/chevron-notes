import type { Board, BoardId, DayPlan, LocalDate } from '../../domain'
import { BoardNotFoundError, type BoardRepository, type DayRepository, type TodoIndexEntry } from '../../storage'

/** In-memory repositories for the store tests. */

export class FakeBoardRepo implements BoardRepository {
  stored = new Map<BoardId, Board>()
  saves = 0
  async list() {
    return [...this.stored.values()].reverse().map((b) => ({ id: b.id, name: b.name, updatedAt: '' }))
  }
  async load(id: BoardId) {
    const b = this.stored.get(id)
    if (!b) throw new BoardNotFoundError('gone')
    return b
  }
  async save(b: Board) {
    this.saves++
    await Promise.resolve()
    this.stored.delete(b.id)
    this.stored.set(b.id, b)
  }
  async delete(id: BoardId) {
    this.stored.delete(id)
  }
}

/** Days in memory, with a todo index read from a board repository, as the server does. */
export class FakeDayRepo implements DayRepository {
  days = new Map<LocalDate, DayPlan>()
  saves: DayPlan[] = []
  failSaves = false
  constructor(private readonly boards: FakeBoardRepo) {}
  async listDays() {
    return [...this.days.keys()].sort().reverse()
  }
  async loadDay(date: LocalDate) {
    return this.days.get(date) ?? null
  }
  async saveDay(plan: DayPlan) {
    await Promise.resolve()
    if (this.failSaves) throw new Error('disk full')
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
