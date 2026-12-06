import { describe, expect, it } from 'vitest'
import { addItem, createBoard, createDay, planBlock, startItem, type DayPlan } from '../domain'
import { testContext } from '../domain/testing'
import { BoardNotFoundError, RepositoryError, RepositoryUnavailableError } from './BoardRepository'
import { HttpBoardRepository } from './HttpBoardRepository'
import { HttpDayRepository } from './HttpDayRepository'
import { parseBoard, parseDay, parseDayList, parseTodoIndex } from './serialize'

const fakeFetch = (respond: () => Response | Promise<Response>): typeof fetch => async () => respond()
const api = (status: number) => new Response(null, { status, headers: { 'X-Chevron-Api': '1' } })

describe('parseBoard', () => {
  it('accepts a board and rejects other shapes or versions', () => {
    const board = createBoard(testContext())
    expect(parseBoard(JSON.parse(JSON.stringify(board)))).toEqual(board)
    expect(() => parseBoard({ ...board, schemaVersion: 99 })).toThrow(/version/)
    expect(() => parseBoard({ ...board, notes: [{ id: 1 }] })).toThrow(RepositoryError)
    expect(() => parseBoard([])).toThrow(RepositoryError)
  })

  it('turns the question flag of version 1 into a label', () => {
    const board = createBoard(testContext())
    const note = { id: 'n', text: 'why', createdAt: '' }
    const v1 = { ...board, schemaVersion: 1, notes: [{ ...note, question: true }, { ...note, id: 'm', question: false }] }
    expect(parseBoard(v1).notes).toEqual([{ ...note, labels: ['question'] }, { ...note, id: 'm' }])
    expect(parseBoard(v1).schemaVersion).toBe(3)
  })

  it('migrates version 2 to 3 and keeps its notes as they are', () => {
    const board = createBoard(testContext())
    const notes = [{ id: 'n', text: 'ship it', createdAt: '', labels: ['todo'] }]
    const v3 = parseBoard({ ...board, schemaVersion: 2, notes })
    expect(v3.schemaVersion).toBe(3)
    expect(v3.notes).toEqual(notes)
  })

  it('accepts an estimate in whole positive minutes only', () => {
    const board = createBoard(testContext())
    const withEstimate = (estimate: unknown) => ({ ...board, notes: [{ id: 'n', text: 't', createdAt: '', estimate }] })
    expect(parseBoard(withEstimate(20)).notes[0]!.estimate).toBe(20)
    expect(parseBoard({ ...withEstimate(45), schemaVersion: 2 }).notes[0]!.estimate).toBe(45)
    for (const bad of [0, -5, 1.5, '20', null]) expect(() => parseBoard(withEstimate(bad))).toThrow(RepositoryError)
  })
})

describe('HttpBoardRepository', () => {
  it('reports a missing board', async () => {
    const repo = new HttpBoardRepository('/api', fakeFetch(() => api(404)))
    await expect(repo.load('x')).rejects.toBeInstanceOf(BoardNotFoundError)
  })

  it('rejects a malformed board list', async () => {
    const repo = new HttpBoardRepository('/api', fakeFetch(() => new Response('[{"id":1}]', { headers: { 'X-Chevron-Api': '1' } })))
    await expect(repo.list()).rejects.toBeInstanceOf(RepositoryError)
  })

  it('reports an unreachable API as unavailable', async () => {
    const down = new HttpBoardRepository('/api', fakeFetch(() => Promise.reject(new TypeError('fetch failed'))))
    await expect(down.list()).rejects.toBeInstanceOf(RepositoryUnavailableError)
    // The Vite proxy answers 500 without the API's header when the API is down.
    const proxy = new HttpBoardRepository('/api', fakeFetch(() => new Response(null, { status: 500 })))
    await expect(proxy.save(createBoard(testContext()))).rejects.toBeInstanceOf(RepositoryUnavailableError)
  })

  it('reports a refused save', async () => {
    const repo = new HttpBoardRepository('/api', fakeFetch(() => api(500)))
    await expect(repo.save(createBoard(testContext()))).rejects.toBeInstanceOf(RepositoryError)
  })
})

/** A day with one planned, running item, as stored. */
function storedDay(): DayPlan {
  const ctx = testContext()
  let plan = addItem(createDay('2026-12-05'), { boardId: 'b', noteId: 'n' }, 'Review PR', ctx)
  plan = planBlock(plan, plan.items[0]!.id, 660, 20)
  return JSON.parse(JSON.stringify(startItem(plan, plan.items[0]!.id, ctx)))
}

describe('parseDay', () => {
  it('accepts a stored day', () => {
    const day = storedDay()
    expect(parseDay(day)).toEqual(day)
    expect(parseDay(createDay('2026-12-05'))).toEqual(createDay('2026-12-05'))
  })

  it('rejects other versions and bad shapes', () => {
    const day = storedDay()
    const item = day.items[0]!
    const withItem = (patch: Record<string, unknown>) => ({ ...day, items: [{ ...item, ...patch }] })
    expect(() => parseDay({ ...day, schemaVersion: 2 })).toThrow(/version/)
    for (const bad of [
      [],
      null,
      { ...day, date: '2026-02-30' },
      { ...day, ownerId: 'me' },
      { ...day, items: {} },
      { ...day, wrappedAt: 5 },
      withItem({ ref: { boardId: 'b' } }),
      withItem({ block: { start: 600 } }),
      withItem({ block: { start: 600, minutes: 0 } }),
      withItem({ sessions: [{ start: 'x' }] }),
      withItem({ doneAt: undefined }),
      withItem({ carriedFrom: 'yesterday' }),
      withItem({ priorMinutes: -1 }),
      withItem({ carry: 'yes' }),
    ])
      expect(() => parseDay(bad)).toThrow(RepositoryError)
  })

  it('rejects more than one running session, and repairs sessions that end before they start', () => {
    const day = storedDay()
    const item = day.items[0]!
    const t = (hhmm: string) => `2026-12-05T${hhmm}:00.000Z`
    const withSessions = (...sessions: { start: string; end: string | null }[]) => ({ ...day, items: [{ ...item, sessions }] })
    // Two timers on one item, or one on each of two items.
    expect(() => parseDay(withSessions({ start: t('09:00'), end: null }, { start: t('10:00'), end: null }))).toThrow(RepositoryError)
    const other = { ...item, id: 'other', ref: { boardId: 'b', noteId: 'm' } }
    expect(() => parseDay({ ...day, items: [item, other] })).toThrow(RepositoryError)
    // The clock went backwards: the session ends at its start instead.
    expect(parseDay(withSessions({ start: t('10:00'), end: t('09:00') })).items[0]!.sessions).toEqual([
      { start: t('10:00'), end: t('10:00') },
    ])
    expect(() => parseDay(withSessions({ start: t('09:00'), end: 'later' }))).toThrow(RepositoryError)
    expect(() => parseDay(withSessions({ start: 'soon', end: null }))).toThrow(RepositoryError)
    // A closed session and one running one are fine, as is a zero-length one.
    const ok = withSessions({ start: t('09:00'), end: t('09:00') }, { start: t('10:00'), end: null })
    expect(parseDay(ok)).toEqual(ok)
  })
})

describe('parseTodoIndex and parseDayList', () => {
  it('check their shapes', () => {
    const entry = { boardId: 'b', boardName: 'Work', noteId: 'n', text: 'x', createdAt: '' }
    expect(parseTodoIndex([entry, { ...entry, estimate: 20 }])).toHaveLength(2)
    expect(() => parseTodoIndex([{ ...entry, estimate: 0 }])).toThrow(RepositoryError)
    expect(() => parseTodoIndex([{ ...entry, noteId: 1 }])).toThrow(RepositoryError)
    expect(() => parseTodoIndex({})).toThrow(RepositoryError)
    expect(parseDayList(['2026-12-05'])).toEqual(['2026-12-05'])
    expect(() => parseDayList(['12/05/2026'])).toThrow(RepositoryError)
  })
})

describe('HttpDayRepository', () => {
  it('reads a missing day as null', async () => {
    const repo = new HttpDayRepository('/api', fakeFetch(() => api(404)))
    expect(await repo.loadDay('2026-12-05')).toBeNull()
  })

  it('reports an unreachable API and refused requests', async () => {
    const down = new HttpDayRepository('/api', fakeFetch(() => Promise.reject(new TypeError('fetch failed'))))
    await expect(down.todos()).rejects.toBeInstanceOf(RepositoryUnavailableError)
    const refusing = new HttpDayRepository('/api', fakeFetch(() => api(500)))
    await expect(refusing.saveDay(createDay('2026-12-05'))).rejects.toBeInstanceOf(RepositoryError)
    await expect(refusing.listDays()).rejects.toBeInstanceOf(RepositoryError)
  })
})
