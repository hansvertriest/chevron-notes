import { newUuid } from './ids'
import { checkRelationTypeDraft, STARTER_RELATION_TYPES, type RelationTypeDraft } from './relationTypes'
import {
  INBOX_ID,
  SCHEMA_VERSION,
  LABELS,
  type Board,
  type Label,
  type Note,
  type NoteId,
  type Relation,
  type RelationId,
  type RelationType,
  type RelationTypeId,
} from './types'

/**
 * Board operations. Every command is pure: it takes a board and returns a new
 * one, so the UI can keep the last saved board and the store can retry saves.
 */

export class DomainError extends Error {}

/** What commands need from the outside world, injected so tests are deterministic. */
export interface Context {
  newId: () => string
  now: () => string
}

export const systemContext: Context = {
  newId: newUuid,
  now: () => new Date().toISOString(),
}

export function createBoard(ctx: Context, name = 'My board'): Board {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: ctx.newId(),
    ownerId: null,
    name,
    notes: [],
    relations: [],
    relationTypes: STARTER_RELATION_TYPES.map((t) => ({ ...t })),
  }
}

/* ---------- queries ---------- */

const norm = (text: string) => text.trim().toLowerCase()

export function noteById(board: Board, id: NoteId): Note | undefined {
  return board.notes.find((n) => n.id === id)
}

export function relationTypeById(board: Board, id: RelationTypeId): RelationType | undefined {
  return board.relationTypes.find((t) => t.id === id)
}

/** Same text means the same note: the match ignores case and surrounding space. */
export function findNoteByText(board: Board, text: string): Note | undefined {
  const t = norm(text)
  return t ? board.notes.find((n) => norm(n.text) === t) : undefined
}

/** Notes whose text contains the query, best matches first. */
export function searchNotes(board: Board, query: string, limit = 6): Note[] {
  const q = norm(query)
  if (!q) return board.notes.slice(-limit).reverse()
  const score = (n: Note) => {
    const t = norm(n.text)
    return t === q ? 0 : t.startsWith(q) ? 1 : 2
  }
  return board.notes
    .filter((n) => norm(n.text).includes(q))
    .sort((a, b) => score(a) - score(b))
    .slice(0, limit)
}

export function relationsOf(board: Board, noteId: NoteId): Relation[] {
  return board.relations.filter((r) => r.from === noteId || r.to === noteId)
}

/* ---------- adding a chain ---------- */

/**
 * `labels` are added to the note; a chain never removes a label from an
 * existing note. `estimate` (minutes, from `~30m`) replaces the note's
 * estimate; without one the note keeps the estimate it has.
 */
export type ChainNode =
  | { kind: 'existing'; id: NoteId; labels?: Label[]; estimate?: number }
  | { kind: 'new'; text: string; labels?: Label[]; estimate?: number }

/**
 * The label rules: text that starts with `TODO:` is a todo and text that ends
 * with `?` is a question, and neither marker is part of the text.
 * `TODO: ask why it is slow?` becomes the text `ask why it is slow`, with both labels.
 */
export function splitLabels(raw: string): { text: string; labels: Label[] } {
  const todo = /^\s*todo:\s*(.*)$/is.exec(raw)
  const rest = todo ? todo[1]! : raw
  const question = /^(.*?)\s*\?+\s*$/s.exec(rest)
  const found = { todo: !!todo, question: !!question }
  return { text: (question ? question[1]! : rest).trim(), labels: LABELS.filter((l) => found[l]) }
}

/** The labels of both lists, in the order of `LABELS`. */
function mergeLabels(a: readonly Label[] = [], b: readonly Label[] = []): Label[] {
  return LABELS.filter((l) => a.includes(l) || b.includes(l))
}

export interface ChainLink {
  typeId: RelationTypeId
  /** False when the inverse name was typed: the link is stored the other way round. */
  canonical: boolean
  /** Index of the node the link starts at, when it isn't the previous node. */
  from?: number
}

/** `nodes[links[i].from ?? i] -links[i]-> nodes[i + 1]`, so there is one link fewer than nodes. */
export interface ChainPlan {
  nodes: ChainNode[]
  links: ChainLink[]
}

export interface ChainResult {
  board: Board
  /** The note of each node in the plan, in the same order. */
  nodeIds: NoteId[]
  createdNoteIds: NoteId[]
  createdRelationIds: RelationId[]
  /** Every note the chain mentions, new or existing. */
  chainNoteIds: NoteId[]
}

export function applyChain(board: Board, plan: ChainPlan, ctx: Context): ChainResult {
  if (plan.nodes.length === 0) throw new DomainError('Nothing to add.')
  if (plan.links.length !== plan.nodes.length - 1)
    throw new DomainError('A relation needs a node on both sides.')

  const now = ctx.now()
  const notes = [...board.notes]
  const relations = [...board.relations]
  const createdNoteIds: NoteId[] = []
  const createdRelationIds: RelationId[] = []

  /** Adds the node's labels and sets its estimate, on an existing note. */
  const update = (id: NoteId, node: ChainNode) => {
    const i = notes.findIndex((n) => n.id === id)
    if (i < 0) return
    const labels = node.labels ?? []
    if (labels.some((l) => !notes[i]!.labels?.includes(l)))
      notes[i] = { ...notes[i]!, labels: mergeLabels(notes[i]!.labels, labels) }
    if (node.estimate !== undefined && notes[i]!.estimate !== node.estimate)
      notes[i] = { ...notes[i]!, estimate: node.estimate }
  }

  for (const node of plan.nodes) {
    if (node.estimate !== undefined && !(Number.isInteger(node.estimate) && node.estimate > 0))
      throw new DomainError('An estimate is a whole number of minutes above zero.')
  }

  const ids = plan.nodes.map((node) => {
    if (node.kind === 'existing') {
      if (!notes.some((n) => n.id === node.id)) throw new DomainError('That note no longer exists.')
      update(node.id, node)
      return node.id
    }
    const text = node.text.trim()
    if (!text) throw new DomainError('A note needs some text.')
    const same = notes.find((n) => norm(n.text) === norm(text))
    if (same) {
      update(same.id, node)
      return same.id
    }
    const labels = mergeLabels(node.labels)
    const note: Note = {
      id: ctx.newId(),
      text,
      createdAt: now,
      ...(labels.length ? { labels } : {}),
      ...(node.estimate !== undefined ? { estimate: node.estimate } : {}),
    }
    notes.push(note)
    createdNoteIds.push(note.id)
    return note.id
  })

  plan.links.forEach((link, i) => {
    if (!relationTypeById(board, link.typeId)) throw new DomainError('Unknown relation type.')
    const a = ids[link.from ?? i]!
    const b = ids[i + 1]!
    if (a === b) throw new DomainError('A note can’t relate to itself.')
    const [from, to] = link.canonical ? [a, b] : [b, a]
    const exists = relations.some((r) => r.typeId === link.typeId && r.from === from && r.to === to)
    if (exists) return
    const relation: Relation = { id: ctx.newId(), typeId: link.typeId, from, to, createdAt: now }
    relations.push(relation)
    createdRelationIds.push(relation.id)
  })

  return {
    board: { ...board, notes, relations },
    nodeIds: ids,
    createdNoteIds,
    createdRelationIds,
    chainNoteIds: [...new Set(ids)],
  }
}

/* ---------- editing ---------- */

export function renameBoard(board: Board, name: string): Board {
  const n = name.trim()
  if (!n) throw new DomainError('A board needs a name.')
  if (board.id === INBOX_ID) throw new DomainError('The Inbox can’t be renamed.')
  return { ...board, name: n }
}

export function updateNoteText(board: Board, id: NoteId, text: string): Board {
  const t = text.trim()
  if (!t) throw new DomainError('A note needs some text.')
  if (!noteById(board, id)) throw new DomainError('That note no longer exists.')
  const same = findNoteByText(board, t)
  if (same && same.id !== id) throw new DomainError('Another note already has this text.')
  return { ...board, notes: board.notes.map((n) => (n.id === id ? { ...n, text: t } : n)) }
}

/** Puts a note right before or after another one; the layout places siblings in this order. */
export function reorderNote(board: Board, id: NoteId, beside: NoteId, after: boolean): Board {
  const note = noteById(board, id)
  if (!note || !noteById(board, beside)) throw new DomainError('That note no longer exists.')
  if (id === beside) return board
  const rest = board.notes.filter((n) => n.id !== id)
  const at = rest.findIndex((n) => n.id === beside) + (after ? 1 : 0)
  return { ...board, notes: [...rest.slice(0, at), note, ...rest.slice(at)] }
}

export function setNoteLabels(board: Board, id: NoteId, labels: readonly Label[]): Board {
  if (!noteById(board, id)) throw new DomainError('That note no longer exists.')
  const kept = mergeLabels(labels)
  return {
    ...board,
    notes: board.notes.map((n) => {
      if (n.id !== id) return n
      const { labels: _, ...rest } = n
      return kept.length ? { ...rest, labels: kept } : rest
    }),
  }
}

/**
 * Sets how long a note takes as a todo, in whole minutes; undefined removes
 * the estimate.
 */
export function setNoteEstimate(board: Board, id: NoteId, minutes: number | undefined): Board {
  if (!noteById(board, id)) throw new DomainError('That note no longer exists.')
  if (minutes !== undefined && !(Number.isInteger(minutes) && minutes > 0)) {
    throw new DomainError('An estimate is a whole number of minutes above zero.')
  }
  return {
    ...board,
    notes: board.notes.map((n) => {
      if (n.id !== id) return n
      const { estimate: _, ...rest } = n
      return minutes === undefined ? rest : { ...rest, estimate: minutes }
    }),
  }
}

/** Deletes a note together with all of its relations. */
export function deleteNote(board: Board, id: NoteId): Board {
  return {
    ...board,
    notes: board.notes.filter((n) => n.id !== id),
    relations: board.relations.filter((r) => r.from !== id && r.to !== id),
  }
}

function mapRelation(board: Board, id: RelationId, f: (r: Relation) => Relation): Board {
  if (!board.relations.some((r) => r.id === id)) throw new DomainError('That relation no longer exists.')
  return { ...board, relations: board.relations.map((r) => (r.id === id ? f(r) : r)) }
}

export function setRelationType(board: Board, id: RelationId, typeId: RelationTypeId): Board {
  if (!relationTypeById(board, typeId)) throw new DomainError('Unknown relation type.')
  return mapRelation(board, id, (r) => ({ ...r, typeId }))
}

export function swapRelation(board: Board, id: RelationId): Board {
  return mapRelation(board, id, (r) => ({ ...r, from: r.to, to: r.from }))
}

export function deleteRelation(board: Board, id: RelationId): Board {
  return { ...board, relations: board.relations.filter((r) => r.id !== id) }
}

/* ---------- relation types ---------- */

export function addRelationType(
  board: Board,
  draft: RelationTypeDraft,
  ctx: Context,
): { board: Board; type: RelationType } {
  const check = checkRelationTypeDraft(board.relationTypes, draft)
  if (!check.ok) throw new DomainError(check.error)
  const type: RelationType = { id: ctx.newId(), ...check.type }
  return { board: { ...board, relationTypes: [...board.relationTypes, type] }, type }
}

/** The name to show for a relation seen from one of its notes. */
export function nameFrom(board: Board, relation: Relation, noteId: NoteId): string {
  const type = relationTypeById(board, relation.typeId)
  if (!type) return '?'
  return relation.from === noteId ? type.canonical : type.inverse
}
