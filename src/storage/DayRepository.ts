import type { BoardId, DayPlan, LocalDate, NoteId } from '../domain'

/** One open todo as the server's index lists it: a note with the `todo` label. */
export interface TodoIndexEntry {
  boardId: BoardId
  boardName: string
  noteId: NoteId
  text: string
  /** Minutes, when the note has an estimate. */
  estimate?: number
  createdAt: string
}

/**
 * Where day plans are loaded from and saved to, one per date, plus the index
 * of open todos across every board. Like `BoardRepository`, only the
 * implementation changes when the storage does.
 */
export interface DayRepository {
  /** Every stored date, newest first. */
  listDays(): Promise<LocalDate[]>
  /** The plan of one date, or null when that day has none yet. */
  loadDay(date: LocalDate): Promise<DayPlan | null>
  /** Stores the whole plan, replacing what was there. */
  saveDay(plan: DayPlan): Promise<void>
  /** Every note with the `todo` label, on any board. */
  todos(): Promise<TodoIndexEntry[]>
}
