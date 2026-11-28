import { LINKS_SCHEMA_VERSION, SCHEMA_VERSION, type Board, type CrossLinks } from '../domain'
import { RepositoryError, type BoardSummary } from './BoardRepository'

/**
 * Turns stored JSON into a Board, checking its shape. Older schema versions
 * get migrated here: version 1 marked questions with `question: true`.
 */
export function parseBoard(stored: unknown): Board {
  if (!isObject(stored)) throw new RepositoryError('The stored board is not an object.')
  const data: Record<string, unknown> =
    stored.schemaVersion === 1 && Array.isArray(stored.notes)
      ? {
          ...stored,
          schemaVersion: SCHEMA_VERSION,
          notes: stored.notes.map((n) => {
            if (!isObject(n)) return n
            const { question, ...rest } = n
            return question ? { ...rest, labels: ['question'] } : rest
          }),
        }
      : stored
  if (data.schemaVersion !== SCHEMA_VERSION)
    throw new RepositoryError(`Unsupported board schema version: ${String(data.schemaVersion)}.`)
  const ok =
    typeof data.id === 'string' &&
    typeof data.name === 'string' &&
    (data.ownerId === null || typeof data.ownerId === 'string') &&
    Array.isArray(data.notes) &&
    data.notes.every((n) => isObject(n) && typeof n.id === 'string' && typeof n.text === 'string') &&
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

/** The board list from the API, checked. */
export function parseSummaries(data: unknown): BoardSummary[] {
  const ok =
    Array.isArray(data) &&
    data.every((b) => isObject(b) && typeof b.id === 'string' && typeof b.name === 'string' && typeof b.updatedAt === 'string')
  if (!ok) throw new RepositoryError('The board list is malformed.')
  return data as BoardSummary[]
}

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
