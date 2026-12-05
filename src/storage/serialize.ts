import { SCHEMA_VERSION, type Board } from '../domain'
import { RepositoryError, type BoardSummary } from './BoardRepository'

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

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
