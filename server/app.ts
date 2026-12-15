import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { INBOX_ID } from '../src/domain/types.ts'
import type { JsonFile } from './jsonFile.ts'
import type { JsonFolder } from './jsonFolder.ts'

/**
 * The tiny local API. It stores the JSON it is given and knows nothing about
 * the domain beyond a basic shape check; validation lives in the app.
 *
 *   GET    /api/health      → 200
 *   GET    /api/boards      → 200 [{ id, name, updatedAt }], most recent first
 *   GET    /api/boards/:id  → 200 board JSON, or 404
 *   PUT    /api/boards/:id  → 204 after the board is written (its `id` must match)
 *   DELETE /api/boards/:id  → 204, or 404; 409 for the built-in Inbox board
 *   GET    /api/todos       → 200 [{ boardId, boardName, noteId, text, estimate?, createdAt }],
 *                             every note with the `todo` label on any board
 *   GET    /api/days        → 200 ['YYYY-MM-DD', …], newest first
 *   GET    /api/days/:date  → 200 day JSON, or 404
 *   PUT    /api/days/:date  → 204 after the day is written (its `date` must match)
 *   PUT    /api/days/:date?create=1
 *                           → the same, but 409 (and nothing written) when that day exists
 *   GET    /api/links       → 200 the cross-board links (an empty set when none are stored)
 *   PUT    /api/links       → 204 after the links are written
 *
 * Every response carries `X-Chevron-Api`, so the app can tell this API's
 * answers from a dev proxy's error page when the API isn't running.
 */

export const API_HEADER = 'X-Chevron-Api'

const MAX_BODY = 5 * 1024 * 1024

export interface Folders {
  boards: JsonFolder
  days: JsonFolder
  /** Cross-board links, in one file next to the boards. */
  links: JsonFile
}

export function createApi(folders: Folders): Server {
  return createServer((req, res) => {
    res.setHeader(API_HEADER, '1')
    handle(folders, req, res).catch((e: unknown) => {
      console.error(e)
      send(res, 500, { error: 'Internal error' })
    })
  })
}

async function handle({ boards, days, links }: Folders, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname
  if (path === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true })

  if (path === '/api/boards') {
    if (req.method !== 'GET') return notAllowed(res, 'GET')
    return send(res, 200, await boardList(boards))
  }

  if (path === '/api/todos') {
    if (req.method !== 'GET') return notAllowed(res, 'GET')
    return send(res, 200, await todoIndex(boards))
  }

  if (path === '/api/days') {
    if (req.method !== 'GET') return notAllowed(res, 'GET')
    return send(res, 200, (await days.ids()).filter(isRealDate).sort().reverse())
  }

  if (path === '/api/links') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end((await links.read()) ?? JSON.stringify({ schemaVersion: 1, links: [] }))
    }
    if (req.method !== 'PUT') return notAllowed(res, 'GET, PUT')
    const body = await readBody(req)
    if (body === null) return send(res, 413, { error: 'Links too large' })
    let data: unknown
    try {
      data = JSON.parse(body)
    } catch {
      return send(res, 400, { error: 'Invalid JSON' })
    }
    if (!isObject(data) || !Array.isArray(data.links)) return send(res, 400, { error: 'Not a set of links' })
    await links.write(JSON.stringify(data, null, 2) + '\n')
    res.writeHead(204)
    return res.end()
  }

  const board = /^\/api\/boards\/([^/]+)$/.exec(path)
  if (board) {
    const id = decode(board[1]!)
    if (id === null || !boards.isId(id)) return send(res, 400, { error: 'Bad board id' })
    return document(boards, id, 'id', 'board', req, res, true)
  }

  const day = /^\/api\/days\/([^/]+)$/.exec(path)
  if (day) {
    const date = decode(day[1]!)
    if (date === null || !days.isId(date) || !isRealDate(date)) return send(res, 400, { error: 'Bad date, expected YYYY-MM-DD' })
    return document(days, date, 'date', 'day', req, res, false, url.searchParams.get('create') === '1')
  }

  send(res, 404, { error: 'Not found' })
}

/** GET and PUT (and DELETE when allowed) on one document whose `key` field must match the URL. */
async function document(
  folder: JsonFolder,
  id: string,
  key: 'id' | 'date',
  what: string,
  req: IncomingMessage,
  res: ServerResponse,
  deletable: boolean,
  createOnly = false,
) {
  if (req.method === 'GET') {
    const json = await folder.read(id)
    if (json === null) return send(res, 404, { error: `No such ${what}` })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(json)
  }

  if (req.method === 'PUT') {
    const body = await readBody(req)
    if (body === null) return send(res, 413, { error: `${capitalize(what)} too large` })
    let data: unknown
    try {
      data = JSON.parse(body)
    } catch {
      return send(res, 400, { error: 'Invalid JSON' })
    }
    if (!isObject(data) || typeof data.schemaVersion !== 'number') return send(res, 400, { error: `Not a ${what}` })
    if (data[key] !== id) return send(res, 400, { error: `${capitalize(what)} ${key} does not match the URL` })
    const json = JSON.stringify(data, null, 2) + '\n'
    if (createOnly) {
      if (!(await folder.create(id, json))) return send(res, 409, { error: `That ${what} already exists` })
    } else await folder.write(id, json)
    res.writeHead(204)
    return res.end()
  }

  if (req.method === 'DELETE' && deletable) {
    if (id === INBOX_ID) return send(res, 409, { error: 'The Inbox can’t be deleted' })
    if (!(await folder.remove(id))) return send(res, 404, { error: `No such ${what}` })
    res.writeHead(204)
    return res.end()
  }

  notAllowed(res, deletable ? 'GET, PUT, DELETE' : 'GET, PUT')
}

async function boardList(boards: JsonFolder) {
  return (await boards.entries()).map(({ id, data, updatedAt }) => ({
    id,
    name: isObject(data) && typeof data.name === 'string' ? data.name : 'Untitled',
    updatedAt,
  }))
}

/**
 * Every open todo on every board, read straight from the files: only the
 * notes' `labels`, `text`, `estimate` and `createdAt` are looked at, and a
 * board that doesn't look like one is skipped. An estimate that isn't a
 * positive whole number is left out, so one bad note can't break the index.
 */
async function todoIndex(boards: JsonFolder) {
  const out: unknown[] = []
  for (const { id, data } of await boards.entries()) {
    if (!isObject(data) || !Array.isArray(data.notes)) continue
    const boardName = typeof data.name === 'string' ? data.name : 'Untitled'
    for (const n of data.notes) {
      if (!isObject(n) || typeof n.id !== 'string' || typeof n.text !== 'string') continue
      if (!Array.isArray(n.labels) || !n.labels.includes('todo')) continue
      out.push({
        boardId: id,
        boardName,
        noteId: n.id,
        text: n.text,
        ...(isMinutes(n.estimate) ? { estimate: n.estimate } : {}),
        createdAt: typeof n.createdAt === 'string' ? n.createdAt : '',
      })
    }
  }
  return out
}

/** A URL path segment, decoded; null for a malformed escape such as `%zz`. */
function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/** `YYYY-MM-DD` that names a day on the calendar (not 2026-02-30). */
function isRealDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toISOString().slice(0, 10) === s
}

/** A positive whole number of minutes, as `isMinutes` in `src/storage/serialize.ts` checks it. */
function isMinutes(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const capitalize = (s: string) => s[0]!.toUpperCase() + s.slice(1)

function notAllowed(res: ServerResponse, allow: string) {
  res.setHeader('Allow', allow)
  send(res, 405, { error: 'Method not allowed' })
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        resolve(null)
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
