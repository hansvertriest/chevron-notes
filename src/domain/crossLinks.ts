import { DomainError, noteById, relationTypeById, type Context } from './board'
import { LABELS, type Board, type BoardId, type Note, type NoteId, type Relation, type RelationType } from './types'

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

/* ---------- moving a note to another board ---------- */

export interface MoveResult {
  source: Board
  target: Board
  links: CrossLinks
  /** The note on the target: the moved one, or one that already had its text. */
  noteId: NoteId
  /** Relations on the source that became cross-board links. */
  linked: number
}

const norm = (text: string) => text.trim().toLowerCase()

/**
 * Moves a note to another board. Nothing is lost:
 *
 * - its relations on the source become cross-board links to the notes they
 *   pointed to;
 * - its cross-board links follow it; one that now joins two notes on the
 *   target becomes a normal relation there (adding the relation type when
 *   the target doesn't have it).
 *
 * A note with the same text on the target is reused and gets this note's labels.
 */
export function moveNote(source: Board, target: Board, id: NoteId, links: CrossLinks, ctx: Context): MoveResult {
  if (source.id === target.id) throw new DomainError('The note is already on this board.')
  const note = noteById(source, id)
  if (!note) throw new DomainError('That note no longer exists.')

  // 1. The note on the target.
  const existing = target.notes.find((n) => norm(n.text) === norm(note.text))
  let notes: Note[]
  let noteId: NoteId
  if (existing) {
    noteId = existing.id
    const labels = LABELS.filter((l) => existing.labels?.includes(l) || note.labels?.includes(l))
    notes = target.notes.map((n) => (n.id === existing.id && labels.length ? { ...n, labels } : n))
  } else {
    noteId = target.notes.some((n) => n.id === note.id) ? ctx.newId() : note.id
    notes = [...target.notes, { ...note, id: noteId }]
  }
  const was: NoteRef = { boardId: source.id, noteId: id }
  const now: NoteRef = { boardId: target.id, noteId }
  const moved = (ref: NoteRef) => (same(ref, was) ? now : ref)

  // 2. Its relations on the source become cross-board links.
  const mine = source.relations.filter((r) => r.from === id || r.to === id)
  let next = links
  for (const r of mine) {
    const type = relationTypeById(source, r.typeId)
    if (!type) continue
    const at = (n: NoteId): NoteRef => (n === id ? now : { boardId: source.id, noteId: n })
    next = addCrossLink(next, at(r.from), at(r.to), typeOf(type), true, ctx).links
  }

  // 3. Its cross-board links follow it; those now within the target become relations.
  let relationTypes = target.relationTypes
  const relations: Relation[] = [...target.relations]
  const kept: CrossLink[] = []
  for (const l of next.links) {
    const from = moved(l.from)
    const to = moved(l.to)
    if (from.boardId !== target.id || to.boardId !== target.id) {
      kept.push(from === l.from && to === l.to ? l : { ...l, from, to })
      continue
    }
    if (from.noteId === to.noteId) continue
    let type = relationTypes.find((t) => t.canonical === l.type.canonical && t.inverse === l.type.inverse)
    if (!type) {
      type = { id: ctx.newId(), ...l.type }
      relationTypes = [...relationTypes, type]
    }
    const typeId = type.id
    if (!relations.some((r) => r.typeId === typeId && r.from === from.noteId && r.to === to.noteId))
      relations.push({ id: ctx.newId(), typeId, from: from.noteId, to: to.noteId, createdAt: l.createdAt })
  }

  return {
    source: {
      ...source,
      notes: source.notes.filter((n) => n.id !== id),
      relations: source.relations.filter((r) => r.from !== id && r.to !== id),
    },
    target: { ...target, notes, relations, relationTypes },
    links: { ...next, links: kept },
    noteId,
    linked: mine.length,
  }
}
