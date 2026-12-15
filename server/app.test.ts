import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addItem, applyChain, createBoard, createDay, startItem } from '../src/domain'
import { testContext } from '../src/domain/testing'
import { BoardNotFoundError, DayExistsError, HttpBoardRepository, HttpDayRepository } from '../src/storage'
import { createApi } from './app.ts'
import { JsonFile } from './jsonFile.ts'
import { BOARD_ID, DAY_ID, JsonFolder } from './jsonFolder.ts'

let dir: string
let folder: JsonFolder
let days: JsonFolder
let base: string
let close: () => Promise<void>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'chevron-'))
  folder = new JsonFolder(join(dir, 'nested', 'boards'), BOARD_ID)
  days = new JsonFolder(join(dir, 'nested', 'days'), DAY_ID)
  const server = createApi({ boards: folder, days, links: new JsonFile(join(dir, 'nested', 'boards', 'cross-board.links.json')) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  close = () => new Promise((r) => server.close(() => r()))
})

afterEach(async () => {
  await close()
  await rm(dir, { recursive: true, force: true })
})

describe('local API', () => {
  it('stores cross-board links in their own file, outside the board list', async () => {
    const repo = new HttpBoardRepository(base)
    expect(await repo.loadLinks()).toEqual({ schemaVersion: 1, links: [] })
    const links = {
      schemaVersion: 1 as const,
      links: [{ id: 'l1', type: { canonical: '->', inverse: '->', tone: 'neutral' as const, plain: true }, from: { boardId: 'a', noteId: 'x' }, to: { boardId: 'b', noteId: 'y' }, createdAt: '2026-01-01T00:00:00.000Z' }],
    }
    await repo.saveLinks(links)
    expect(await repo.loadLinks()).toEqual(links)
    expect(JSON.parse(await readFile(join(folder.dir, 'cross-board.links.json'), 'utf8'))).toEqual(links)
    expect(await repo.list()).toEqual([])
  })

  it('refuses to delete the Inbox board', async () => {
    const res = await fetch(`${base}/boards/inbox`, { method: 'DELETE' })
    expect(res.status).toBe(409)
  })

  it('round-trips a board through the repository', async () => {
    const ctx = testContext()
    const repo = new HttpBoardRepository(base)
    expect(await repo.list()).toEqual([])
    const { board } = applyChain(createBoard(ctx), { nodes: [{ kind: 'new', text: 'hello' }], links: [] }, ctx)
    await expect(repo.load(board.id)).rejects.toBeInstanceOf(BoardNotFoundError)
    await repo.save(board)
    expect(await repo.load(board.id)).toEqual(board)
    const onDisk = JSON.parse(await readFile(join(folder.dir, `${board.id}.json`), 'utf8'))
    expect(onDisk.schemaVersion).toBe(3)
  })

  it('keeps boards apart, lists them and deletes one', async () => {
    const ctx = testContext()
    const repo = new HttpBoardRepository(base)
    const a = createBoard(ctx, 'Alpha')
    const b = createBoard(ctx, 'Beta')
    await repo.save(a)
    await repo.save(b)
    await repo.save({ ...a, name: 'Alpha 2' })
    const list = await repo.list()
    expect(list.map((s) => s.name).sort()).toEqual(['Alpha 2', 'Beta'])
    expect((await repo.load(b.id)).name).toBe('Beta')
    await repo.delete(a.id)
    expect((await repo.list()).map((s) => s.id)).toEqual([b.id])
    await repo.delete(a.id) // already gone is fine
  })

  it('refuses bodies that are not a board, or that name another board', async () => {
    const put = (id: string, body: string) => fetch(`${base}/boards/${id}`, { method: 'PUT', body })
    expect((await put('x', 'nope')).status).toBe(400)
    expect((await put('x', '{"a":1}')).status).toBe(400)
    expect((await put('x', '{"schemaVersion":1,"id":"y"}')).status).toBe(400)
    expect((await fetch(`${base}/other`)).status).toBe(404)
    expect((await fetch(`${base}/boards`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${base}/boards/x`, { method: 'PATCH' })).status).toBe(405)
  })

  it('refuses ids that could escape the folder', async () => {
    expect((await fetch(`${base}/boards/..%2Fsecret`)).status).toBe(400)
    expect((await fetch(`${base}/boards/a.b`)).status).toBe(400)
    expect((await fetch(`${base}/boards/%E0%A4%A`)).status).toBe(400)
    expect((await fetch(`${base}/boards/%zz`)).status).toBe(400)
  })
})

const json = (body: unknown) => JSON.stringify(body)
const putDay = (date: string, body: string) => fetch(`${base}/days/${date}`, { method: 'PUT', body })

describe('days API', () => {
  it('stores, reads and lists days, newest first', async () => {
    expect(await (await fetch(`${base}/days`)).json()).toEqual([])
    expect((await fetch(`${base}/days/2026-12-05`)).status).toBe(404)
    for (const date of ['2026-12-03', '2026-12-05', '2026-11-30'])
      expect((await putDay(date, json(createDay(date)))).status).toBe(204)
    const day = { ...createDay('2026-12-05'), wrappedAt: '2026-12-05T17:30:00.000Z' }
    expect((await putDay('2026-12-05', json(day))).status).toBe(204)
    expect(await (await fetch(`${base}/days/2026-12-05`)).json()).toEqual(day)
    expect(await (await fetch(`${base}/days`)).json()).toEqual(['2026-12-05', '2026-12-03', '2026-11-30'])
    expect(await readFile(join(days.dir, '2026-12-05.json'), 'utf8')).toContain('"wrappedAt"')
  })

  it('round-trips a day and the todo index through the repository', async () => {
    const ctx = testContext()
    const repo = new HttpDayRepository(base)
    expect(await repo.loadDay('2026-12-05')).toBeNull()
    const { board } = applyChain(createBoard(ctx), { nodes: [{ kind: 'new', text: 'ship', labels: ['todo'] }], links: [] }, ctx)
    await new HttpBoardRepository(base).save(board)
    const [todo] = await repo.todos()
    let plan = addItem(createDay('2026-12-05'), { boardId: todo!.boardId, noteId: todo!.noteId }, todo!.text, ctx)
    plan = startItem(plan, plan.items[0]!.id, ctx)
    await repo.saveDay(plan)
    expect(await repo.loadDay('2026-12-05')).toEqual(plan)
    expect(await repo.listDays()).toEqual(['2026-12-05'])
  })

  it('creates a day only when it has none yet, with ?create=1', async () => {
    const create = (body: unknown) => fetch(`${base}/days/2026-12-05?create=1`, { method: 'PUT', body: json(body) })
    const first = { ...createDay('2026-12-05'), wrappedAt: '2026-12-05T17:30:00.000Z' }
    expect((await create(first)).status).toBe(204)
    expect((await create(createDay('2026-12-05'))).status).toBe(409)
    expect(await (await fetch(`${base}/days/2026-12-05`)).json()).toEqual(first)

    // Through the repository: the second create is a DayExistsError, a plain save still replaces.
    const repo = new HttpDayRepository(base)
    await expect(repo.saveDay(createDay('2026-12-05'), { create: true })).rejects.toBeInstanceOf(DayExistsError)
    await repo.saveDay(createDay('2026-12-05'))
    expect(await repo.loadDay('2026-12-05')).toEqual(createDay('2026-12-05'))
    await repo.saveDay(createDay('2026-12-06'), { create: true })
    expect(await repo.listDays()).toEqual(['2026-12-06', '2026-12-05'])
  })

  it('refuses bad dates, mismatched dates and bodies that are not a day', async () => {
    for (const bad of ['2026-13-01', '2026-02-30', '20261205', 'today', '..%2Fx', '%E0%A4%A', '2026-12-0%'])
      expect((await fetch(`${base}/days/${bad}`)).status).toBe(400)
    expect((await putDay('2026-12-05', json(createDay('2026-12-04')))).status).toBe(400)
    expect((await putDay('2026-12-05', 'nope')).status).toBe(400)
    expect((await putDay('2026-12-05', json({ date: '2026-12-05' }))).status).toBe(400)
    expect((await fetch(`${base}/days/2026-12-05`, { method: 'DELETE' })).status).toBe(405)
    expect((await fetch(`${base}/days`, { method: 'POST' })).status).toBe(405)
  })

  it('leaves foreign files in the days folder out of the list', async () => {
    await putDay('2026-12-05', json(createDay('2026-12-05')))
    await writeFile(join(days.dir, 'notes.json'), '{}')
    await writeFile(join(days.dir, '2026-02-30.json'), '{}')
    expect(await (await fetch(`${base}/days`)).json()).toEqual(['2026-12-05'])
  })
})

describe('todos API', () => {
  it('lists the open todos of every board and skips broken files', async () => {
    const ctx = testContext()
    const repo = new HttpBoardRepository(base)
    const work = applyChain(
      createBoard(ctx, 'Work'),
      {
        nodes: [
          { kind: 'new', text: 'review PR', labels: ['todo'] },
          { kind: 'new', text: 'why slow', labels: ['question'] },
        ],
        links: [{ typeId: 'plain', canonical: true }],
      },
      ctx,
    ).board
    const withEstimate = { ...work, notes: work.notes.map((n) => (n.text === 'review PR' ? { ...n, estimate: 20 } : n)) }
    const todos = applyChain(
      createBoard(ctx, 'Todos'),
      { nodes: [{ kind: 'new', text: 'call dentist', labels: ['todo', 'question'] }], links: [] },
      ctx,
    ).board
    await repo.save(withEstimate)
    await repo.save(todos)
    await writeFile(join(folder.dir, 'broken.json'), '{ half a bo')
    await writeFile(join(folder.dir, 'odd.json'), '{"name":"Odd","notes":"none"}')

    const index = (await (await fetch(`${base}/todos`)).json()) as { noteId: string }[]
    const sorted = [...index].sort((a, b) => a.noteId.localeCompare(b.noteId))
    const review = withEstimate.notes.find((n) => n.text === 'review PR')!
    const dentist = todos.notes[0]!
    expect(sorted).toEqual(
      [
        { boardId: withEstimate.id, boardName: 'Work', noteId: review.id, text: 'review PR', estimate: 20, createdAt: review.createdAt },
        { boardId: todos.id, boardName: 'Todos', noteId: dentist.id, text: 'call dentist', createdAt: dentist.createdAt },
      ].sort((a, b) => a.noteId.localeCompare(b.noteId)),
    )
    expect((await fetch(`${base}/todos`, { method: 'PUT' })).status).toBe(405)
  })

  it('leaves out estimates that are not whole minutes, so the index still parses', async () => {
    const note = (id: string, estimate: unknown) => ({ id, text: id, labels: ['todo'], estimate, createdAt: '' })
    await mkdir(folder.dir, { recursive: true })
    await writeFile(
      join(folder.dir, 'bad.json'),
      json({ name: 'Bad', notes: [note('n1', 12.5), note('n2', -5), note('n3', '20'), note('n4', 0), note('n5', 30)] }),
    )
    const todos = await new HttpDayRepository(base).todos()
    expect(Object.fromEntries(todos.map((t) => [t.noteId, t.estimate]))).toEqual({
      n1: undefined,
      n2: undefined,
      n3: undefined,
      n4: undefined,
      n5: 30,
    })
  })
})

describe('JsonFolder.adopt', () => {
  it('moves the old single board.json into the folder', async () => {
    const board = createBoard(testContext(), 'Old')
    const legacy = join(dir, 'board.json')
    await mkdir(dir, { recursive: true })
    await writeFile(legacy, JSON.stringify(board))
    expect(await folder.adopt(legacy)).toBe(board.id)
    expect(await folder.adopt(legacy)).toBeNull()
    expect(await folder.entries()).toMatchObject([{ id: board.id, data: { name: 'Old' } }])
  })
})
