import { createBoard, type Context } from './board'
import { linksOnBoard, type CrossLinks } from './crossLinks'
import { INBOX_ID, type Board, type BoardId, type Note } from './types'

/**
 * Two kinds of inbox:
 *
 * - The Inbox board: one built-in board, with the fixed id `inbox`, for quick
 *   notes that belong to no topic board yet. It can't be renamed or deleted.
 * - A board's inbox: the notes on a board with no relation or cross-board
 *   link yet. This
 *   is derived, not stored, so a note leaves it as soon as you link it.
 */

export const INBOX_NAME = 'Inbox'

export const isInbox = (board: Board | BoardId) => (typeof board === 'string' ? board : board.id) === INBOX_ID

export function createInbox(ctx: Context): Board {
  return { ...createBoard(ctx, INBOX_NAME), id: INBOX_ID }
}

/** The board's inbox: its notes without any relation or cross-board link, oldest first. */
export function looseNotes(board: Board, links?: CrossLinks): Note[] {
  const linked = new Set(board.relations.flatMap((r) => [r.from, r.to]))
  for (const l of links ? linksOnBoard(links, board.id) : [])
    for (const end of [l.from, l.to]) if (end.boardId === board.id) linked.add(end.noteId)
  return board.notes.filter((n) => !linked.has(n.id))
}
