import { DAY_SCHEMA_VERSION, isLocalDate, LINKS_SCHEMA_VERSION, repairSessions, SCHEMA_VERSION, type Board, type CrossLinks, type DayPlan, type LocalDate } from '../domain'
import { RepositoryError, type BoardSummary } from './BoardRepository'
import type { TodoIndexEntry } from './DayRepository'

/**
 * Turns stored JSON into a Board, checking its shape. Older schema versions
 * are migrated one step at a time:
 * - 1 → 2: questions were marked with `question: true`, now a label.
 * - 2 → 3: notes may carry an `estimate` in minutes; nothing to convert.
 */
export function parseBoard(stored: unknown): Board {
  if (!isObject(stored)) throw new RepositoryError('The stored board is not an object.')
  let data: Record<string, unknown> = stored
  if (data.schemaVersion === 1 && Array.isArray(data.notes)) data = fromV1(data, data.notes)
  if (data.schemaVersion === 2) data = { ...data, schemaVersion: 3 }
  if (data.schemaVersion !== SCHEMA_VERSION)
    throw new RepositoryError(`Unsupported board schema version: ${String(data.schemaVersion)}.`)
  const ok =
    typeof data.id === 'string' &&
    typeof data.name === 'string' &&
    (data.ownerId === null || typeof data.ownerId === 'string') &&
    Array.isArray(data.notes) &&
    data.notes.every(
      (n) => isObject(n) && typeof n.id === 'string' && typeof n.text === 'string' && (n.estimate === undefined || isMinutes(n.estimate)),
    ) &&
    Array.isArray(data.relations) &&
    data.relations.every(
      (r) => isObject(r) && typeof r.id === 'string' && typeof r.typeId === 'string' && typeof r.from === 'string' && typeof r.to === 'string',
    ) &&
    Array.isArray(data.relationTypes) &&
    data.relationTypes.every(
      (t) => isObject(t) && typeof t.id === 'string' && typeof t.canonical === 'string' && typeof t.inverse === 'string',
    )
  if (!ok) throw new RepositoryError('The stored board is malformed.')
  return data as unknown as Board
}

function fromV1(data: Record<string, unknown>, notes: unknown[]): Record<string, unknown> {
  return {
    ...data,
    schemaVersion: 2,
    notes: notes.map((n) => {
      if (!isObject(n)) return n
      const { question, ...rest } = n
      return question ? { ...rest, labels: ['question'] } : rest
    }),
  }
}

/** A positive whole number of minutes. */
function isMinutes(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0
}

/** The board list from the API, checked. */
export function parseSummaries(data: unknown): BoardSummary[] {
  const ok =
    Array.isArray(data) &&
    data.every((b) => isObject(b) && typeof b.id === 'string' && typeof b.name === 'string' && typeof b.updatedAt === 'string')
  if (!ok) throw new RepositoryError('The board list is malformed.')
  return data as BoardSummary[]
}

/** A stored day plan, checked. Version 1 is the only one so far. */
export function parseDay(stored: unknown): DayPlan {
  if (!isObject(stored)) throw new RepositoryError('The stored day is not an object.')
  if (stored.schemaVersion !== DAY_SCHEMA_VERSION)
    throw new RepositoryError(`Unsupported day schema version: ${String(stored.schemaVersion)}.`)
  const ok =
    typeof stored.date === 'string' &&
    isLocalDate(stored.date) &&
    stored.ownerId === null &&
    isNullable(stored.wrappedAt, isString) &&
    Array.isArray(stored.items) &&
    stored.items.every(isPlanItem) &&
    // At most one timer runs, across the whole day.
    stored.items.flatMap((i) => (i as { sessions: { end: unknown }[] }).sessions).filter((s) => s.end === null).length <= 1
  if (!ok) throw new RepositoryError('The stored day is malformed.')
  // A session saved while the clock went backwards ends before it starts: it
  // is repaired (ended at its start), not refused.
  return repairSessions(stored as unknown as DayPlan)
}

function isPlanItem(i: unknown): boolean {
  return (
    isObject(i) &&
    isString(i.id) &&
    isObject(i.ref) &&
    isString(i.ref.boardId) &&
    isString(i.ref.noteId) &&
    isString(i.text) &&
    isNullable(i.block, (b) => isObject(b) && isFiniteNumber(b.start) && isFiniteNumber(b.minutes) && b.minutes > 0) &&
    Array.isArray(i.sessions) &&
    i.sessions.every(isSession) &&
    isNullable(i.doneAt, isString) &&
    isNullable(i.carriedFrom, (d) => isString(d) && isLocalDate(d)) &&
    isFiniteNumber(i.priorMinutes) &&
    i.priorMinutes >= 0 &&
    typeof i.carry === 'boolean'
  )
}

/** A session with readable timestamps (one that ends before it starts is repaired later). */
function isSession(s: unknown): boolean {
  if (!isObject(s) || !isString(s.start) || !isNullable(s.end, isString)) return false
  if (!Number.isFinite(Date.parse(s.start))) return false
  return s.end === null || Number.isFinite(Date.parse(s.end as string))
}

/** The list of stored dates from the API, checked. */
export function parseDayList(data: unknown): LocalDate[] {
  if (!Array.isArray(data) || !data.every((d) => isString(d) && isLocalDate(d)))
    throw new RepositoryError('The list of days is malformed.')
  return data as LocalDate[]
}

/** The todo index from the API, checked. */
export function parseTodoIndex(data: unknown): TodoIndexEntry[] {
  const ok =
    Array.isArray(data) &&
    data.every(
      (t) =>
        isObject(t) &&
        isString(t.boardId) &&
        isString(t.boardName) &&
        isString(t.noteId) &&
        isString(t.text) &&
        isString(t.createdAt) &&
        (t.estimate === undefined || isMinutes(t.estimate)),
    )
  if (!ok) throw new RepositoryError('The todo index is malformed.')
  return data as TodoIndexEntry[]
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isNullable = (v: unknown, check: (v: unknown) => boolean) => v === null || check(v)

/** The cross-board links from the API, checked. */
export function parseLinks(data: unknown): CrossLinks {
  const ref = (r: unknown) => isObject(r) && typeof r.boardId === 'string' && typeof r.noteId === 'string'
  const ok =
    isObject(data) &&
    data.schemaVersion === LINKS_SCHEMA_VERSION &&
    Array.isArray(data.links) &&
    data.links.every(
      (l) =>
        isObject(l) &&
        typeof l.id === 'string' &&
        isObject(l.type) &&
        typeof l.type.canonical === 'string' &&
        typeof l.type.inverse === 'string' &&
        ref(l.from) &&
        ref(l.to),
    )
  if (!ok) throw new RepositoryError('The cross-board links are malformed.')
  return data as unknown as CrossLinks
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
