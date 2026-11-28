import { createBoard, DomainError, noteById, type Context } from './board'
import { INBOX_ID, LABELS, type Board, type BoardId, type Note, type NoteId } from './types'

/**
 * Two kinds of inbox:
 *
 * - The Inbox board: one built-in board, with the fixed id `inbox`, for quick
 *   notes that belong to no topic board yet. It can't be renamed or deleted.
 * - A board's inbox: the notes on a board that have no relations yet. This
 *   is derived, not stored, so a note leaves it as soon as you link it.
 */

export const INBOX_NAME = 'Inbox'

export const isInbox = (board: Board | BoardId) => (typeof board === 'string' ? board : board.id) === INBOX_ID

export function createInbox(ctx: Context): Board {
  return { ...createBoard(ctx, INBOX_NAME), id: INBOX_ID }
}

/** The board's inbox: its notes without any relation, oldest first. */
export function looseNotes(board: Board): Note[] {
  const linked = new Set(board.relations.flatMap((r) => [r.from, r.to]))
  return board.notes.filter((n) => !linked.has(n.id))
}

export interface MoveResult {
  source: Board
  target: Board
  /** The note on the target: the moved one, or one that already had its text. */
  noteId: NoteId
  /** How many relations on the source went with the note (they can't follow it). */
  droppedRelations: number
}

const norm = (text: string) => text.trim().toLowerCase()

/**
 * Moves a note to another board, where it lands in that board's inbox. Its
 * relations stay behind and are removed, since the notes they point to are
 * not on the target. A note with the same text on the target is reused, and
 * gets this note's labels too.
 */
export function moveNote(source: Board, target: Board, id: NoteId): MoveResult {
  if (source.id === target.id) throw new DomainError('The note is already on this board.')
  const note = noteById(source, id)
  if (!note) throw new DomainError('That note no longer exists.')

  const same = target.notes.find((n) => norm(n.text) === norm(note.text))
  let notes: Note[]
  let noteId: NoteId
  if (same) {
    noteId = same.id
    const labels = LABELS.filter((l) => same.labels?.includes(l) || note.labels?.includes(l))
    notes = target.notes.map((n) => (n.id === same.id && labels.length ? { ...n, labels } : n))
  } else {
    // Keep the id unless the target happens to use it already.
    noteId = target.notes.some((n) => n.id === note.id) ? `${note.id}-${target.id}` : note.id
    notes = [...target.notes, { ...note, id: noteId }]
  }

  const kept = source.relations.filter((r) => r.from !== id && r.to !== id)
  return {
    source: { ...source, notes: source.notes.filter((n) => n.id !== id), relations: kept },
    target: { ...target, notes },
    noteId,
    droppedRelations: source.relations.length - kept.length,
  }
}
