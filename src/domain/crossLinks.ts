import { DomainError, noteById, relationTypeById, type Context } from './board'
import { LABELS, type Board, type BoardId, type NoteId, type Relation, type RelationType } from './types'

/**
 * Links between notes on different boards. They live outside the boards, in
 * one file of their own, so a board file stays self-contained and the same
 * link shows up on both of its boards.
 *
 * Boards each have their own relation types, so a link carries a copy of
 * its type (name pair and tone) instead of a type id.
 */

export const LINKS_SCHEMA_VERSION = 1

export interface NoteRef {
  boardId: BoardId
  noteId: NoteId
}

export type CrossLinkType = Omit<RelationType, 'id'>

/** Stored in canonical direction, like a relation: `from -type.canonical-> to`. */
export interface CrossLink {
  id: string
  type: CrossLinkType
  from: NoteRef
  to: NoteRef
  createdAt: string
}

export interface CrossLinks {
  schemaVersion: typeof LINKS_SCHEMA_VERSION
  links: CrossLink[]
}

export const emptyLinks = (): CrossLinks => ({ schemaVersion: LINKS_SCHEMA_VERSION, links: [] })

const same = (a: NoteRef, b: NoteRef) => a.boardId === b.boardId && a.noteId === b.noteId
const sameType = (a: CrossLinkType, b: CrossLinkType) => a.canonical === b.canonical && a.inverse === b.inverse

export const typeOf = ({ id: _, ...rest }: RelationType): CrossLinkType => rest

/* ---------- queries ---------- */

/** Links with at least one end on this board. */
export function linksOnBoard(links: CrossLinks, boardId: BoardId): CrossLink[] {
  return links.links.filter((l) => l.from.boardId === boardId || l.to.boardId === boardId)
}

export function linksOfNote(links: CrossLinks, ref: NoteRef): CrossLink[] {
  return links.links.filter((l) => same(l.from, ref) || same(l.to, ref))
}

/** The end of a link that is not on `boardId`. */
export function otherEnd(link: CrossLink, boardId: BoardId): NoteRef {
  return link.from.boardId === boardId ? link.to : link.from
}

/* ---------- commands ---------- */

/**
 * Links two notes on different boards. `canonical` false means the inverse
 * name was picked, so the link is stored the other way round. Adding a link
 * that already exists changes nothing.
 */
export function addCrossLink(
  links: CrossLinks,
  a: NoteRef,
  b: NoteRef,
  type: CrossLinkType,
  canonical: boolean,
  ctx: Context,
): { links: CrossLinks; link: CrossLink | null } {
  if (a.boardId === b.boardId) throw new DomainError('Both notes are on the same board: link them in the bar.')
  const [from, to] = canonical ? [a, b] : [b, a]
  if (links.links.some((l) => same(l.from, from) && same(l.to, to) && sameType(l.type, type))) return { links, link: null }
  const link: CrossLink = { id: ctx.newId(), type, from, to, createdAt: ctx.now() }
  return { links: { ...links, links: [...links.links, link] }, link }
}

export function removeCrossLink(links: CrossLinks, id: string): CrossLinks {
  return { ...links, links: links.links.filter((l) => l.id !== id) }
}

export function removeLinksOfNote(links: CrossLinks, ref: NoteRef): CrossLinks {
  return { ...links, links: links.links.filter((l) => !same(l.from, ref) && !same(l.to, ref)) }
}

export function removeLinksOfBoard(links: CrossLinks, boardId: BoardId): CrossLinks {
  return { ...links, links: links.links.filter((l) => l.from.boardId !== boardId && l.to.boardId !== boardId) }
}

/* ---------- moving notes to another board ---------- */

/** The note's graph on its board: every note reachable through relations, the note first. */
export function graphOf(board: Board, id: NoteId): NoteId[] {
  const seen = new Set([id])
  const queue = [id]
  while (queue.length) {
    const n = queue.shift()!
    for (const r of board.relations) {
      const other = r.from === n ? r.to : r.to === n ? r.from : null
      if (other && !seen.has(other)) {
        seen.add(other)
        queue.push(other)
      }
    }
  }
  return [...seen]
}

export interface MoveResult {
  source: Board
  target: Board
  links: CrossLinks
  /** Where each moved note is on the target: itself, or a note that already had its text. */
  moved: Map<NoteId, NoteId>
  /** Relations on the source that became cross-board links. */
  linked: number
}

const norm = (text: string) => text.trim().toLowerCase()

/**
 * Moves notes to another board, one note or a whole graph. Nothing is lost:
 *
 * - relations between moved notes come along as relations;
 * - relations from a moved note to one that stays become cross-board links;
 * - cross-board links follow their notes, and one that now joins two notes
 *   on the target becomes a normal relation there.
 *
 * A relation type the target doesn't have is added to it. A note with the
 * same text on the target is reused and gets the moved note's labels.
 */
export function moveNotes(source: Board, target: Board, ids: readonly NoteId[], links: CrossLinks, ctx: Context): MoveResult {
  if (source.id === target.id) throw new DomainError('Already on this board.')
  if (!ids.length) throw new DomainError('Nothing to move.')
  const set = new Set(ids)

  // 1. The notes on the target.
  let notes = [...target.notes]
  const moved = new Map<NoteId, NoteId>()
  for (const id of ids) {
    const note = noteById(source, id)
    if (!note) throw new DomainError('That note no longer exists.')
    const existing = notes.find((n) => norm(n.text) === norm(note.text))
    if (existing) {
      const labels = LABELS.filter((l) => existing.labels?.includes(l) || note.labels?.includes(l))
      if (labels.length) notes = notes.map((n) => (n.id === existing.id ? { ...n, labels } : n))
      moved.set(id, existing.id)
    } else {
      const noteId = notes.some((n) => n.id === note.id) ? ctx.newId() : note.id
      notes.push({ ...note, id: noteId })
      moved.set(id, noteId)
    }
  }
  const to = (ref: NoteRef): NoteRef =>
    ref.boardId === source.id && set.has(ref.noteId) ? { boardId: target.id, noteId: moved.get(ref.noteId)! } : ref

  // Relations that end up within the target, with the target's own types.
  let relationTypes = target.relationTypes
  const relations: Relation[] = [...target.relations]
  const relate = (type: CrossLinkType, from: NoteId, toId: NoteId, createdAt: string) => {
    if (from === toId) return
    let t = relationTypes.find((x) => x.canonical === type.canonical && x.inverse === type.inverse)
    if (!t) {
      t = { id: ctx.newId(), ...type }
      relationTypes = [...relationTypes, t]
    }
    const typeId = t.id
    if (!relations.some((r) => r.typeId === typeId && r.from === from && r.to === toId))
      relations.push({ id: ctx.newId(), typeId, from, to: toId, createdAt })
  }

  // 2. Relations on the source that touch a moved note.
  let next = links
  let linked = 0
  for (const r of source.relations) {
    if (!set.has(r.from) && !set.has(r.to)) continue
    const type = relationTypeById(source, r.typeId)
    if (!type) continue
    const from = to({ boardId: source.id, noteId: r.from })
    const end = to({ boardId: source.id, noteId: r.to })
    if (from.boardId === target.id && end.boardId === target.id) relate(typeOf(type), from.noteId, end.noteId, r.createdAt)
    else {
      next = addCrossLink(next, from, end, typeOf(type), true, ctx).links
      linked++
    }
  }

  // 3. Cross-board links follow their notes; those now within the target become relations.
  const kept: CrossLink[] = []
  for (const l of next.links) {
    const from = to(l.from)
    const end = to(l.to)
    if (from.boardId === target.id && end.boardId === target.id) relate(l.type, from.noteId, end.noteId, l.createdAt)
    else kept.push(from === l.from && end === l.to ? l : { ...l, from, to: end })
  }

  return {
    source: {
      ...source,
      notes: source.notes.filter((n) => !set.has(n.id)),
      relations: source.relations.filter((r) => !set.has(r.from) && !set.has(r.to)),
    },
    target: { ...target, notes, relations, relationTypes },
    links: { ...next, links: kept },
    moved,
    linked,
  }
}

/** Moves one note; see `moveNotes`. */
export function moveNote(source: Board, target: Board, id: NoteId, links: CrossLinks, ctx: Context) {
  const r = moveNotes(source, target, [id], links, ctx)
  return { ...r, noteId: r.moved.get(id)! }
}
