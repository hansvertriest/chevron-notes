import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, DomainError, TODOS_BOARD_ID, type Context } from '../../domain'
import { createBarActions, dayInput } from './barActions'
import { createBoardStore } from './boardStore'
import { createDayStore } from './dayStore'
import { FakeBoardRepo, FakeDayRepo, gate } from './fakeRepos'
import { createTodoActions } from './todoActions'

function clockAt(h = 9): Context {
  let n = 0
  return { newId: () => `id${++n}`, now: () => new Date(2026, 11, 7, h, 0).toISOString() }
}

/** An open board "Work" holding the note "better logging". */
async function setup() {
  const ctx = clockAt()
  const boardRepo = new FakeBoardRepo()
  const dayRepo = new FakeDayRepo(boardRepo)
  const work = applyChain(createBoard(ctx, 'Work'), { nodes: [{ kind: 'new', text: 'better logging' }], links: [] }, ctx).board
  await boardRepo.save(work)
  const boards = createBoardStore(boardRepo, ctx)
  await boards.load(work.id)
  const actions = createTodoActions(boards, boardRepo, ctx)
  const day = createDayStore(dayRepo, boards, actions, ctx)
  const bar = createBarActions(boards, day, actions, ctx)
  return { ctx, boardRepo, boards, actions, day, bar, work }
}

const noteNamed = (notes: { text: string }[] | undefined, text: string) => notes?.find((n) => n.text === text)

describe('bar actions', () => {
  it('on the canvas, adds a todo with ~ and @time to the open board and plans its block', async () => {
    const { bar, boards, day } = await setup()
    const r = await bar.submit('TODO: Review PR ~20m @11:00', 'canvas')
    expect(r.warning).toBeNull()
    expect(r.target).toMatchObject({ boardName: 'Work', standalone: false })
    expect(noteNamed(boards.board.value.notes, 'Review PR')).toMatchObject({ labels: ['todo'], estimate: 20 })
    expect(day.plan.value?.items).toMatchObject([{ text: 'Review PR', block: { start: 660, minutes: 20 } }])
  })

  it('on the canvas, leaves a todo without ~ or @time in the backlog', async () => {
    const { bar, day } = await setup()
    await bar.submit('TODO: Call dentist', 'canvas')
    expect(day.plan.value?.items ?? []).toEqual([])
  })

  it('turns an existing note into a todo with an estimate, on today', async () => {
    const { bar, boards, day } = await setup()
    await bar.submit('TODO: @better logging ~1h', 'canvas')
    expect(boards.board.value.notes).toHaveLength(1)
    expect(boards.board.value.notes[0]).toMatchObject({ labels: ['todo'], estimate: 60 })
    expect(day.plan.value?.items).toMatchObject([{ text: 'better logging', block: null }])
  })

  it('in the Day view, sends a standalone todo to the Todos board, made on first use, and onto today', async () => {
    const { bar, boards, boardRepo, day, work } = await setup()
    expect(bar.target('TODO: Call dentist ~5m', 'day')).toMatchObject({ boardId: TODOS_BOARD_ID, boardName: 'Todos', standalone: true })
    const r = await bar.submit('TODO: Call dentist ~5m', 'day')
    expect(r.target.boardId).toBe(TODOS_BOARD_ID)
    const todos = boardRepo.stored.get(TODOS_BOARD_ID)
    expect(todos).toMatchObject({ id: TODOS_BOARD_ID, name: 'Todos' })
    expect(noteNamed(todos?.notes, 'Call dentist')).toMatchObject({ labels: ['todo'], estimate: 5 })
    // The open board is untouched, and the switcher lists the new board.
    expect(boards.board.value.id).toBe(work.id)
    expect(boards.board.value.notes).toHaveLength(1)
    expect(boards.boards.value.map((b) => b.id)).toContain(TODOS_BOARD_ID)
    expect(day.plan.value?.items).toMatchObject([{ ref: { boardId: TODOS_BOARD_ID }, text: 'Call dentist', block: null }])
    expect(day.backlog.value).toEqual([])

    // A second one goes onto the same board, and plain todos join today too in Day view.
    await bar.submit('TODO: Pay invoice @14:30', 'day')
    expect(boardRepo.stored.get(TODOS_BOARD_ID)?.notes.map((n) => n.text)).toEqual(['Call dentist', 'Pay invoice'])
    expect(day.plan.value?.items.map((i) => [i.text, i.block])).toEqual([
      ['Call dentist', null],
      ['Pay invoice', { start: 870, minutes: 30 }],
    ])
    expect(bar.todosBoard.value?.notes).toHaveLength(2)
  })

  it('in the Day view, sends a chain with an @ link to the open board', async () => {
    const { bar, boards, boardRepo, day, work } = await setup()
    expect(bar.target('TODO: Write proposal -> @better logging', 'day')).toMatchObject({ boardId: work.id, standalone: false })
    await bar.submit('TODO: Write proposal ~30m -> @better logging', 'day')
    expect(boardRepo.stored.has(TODOS_BOARD_ID)).toBe(false)
    expect(noteNamed(boards.board.value.notes, 'Write proposal')).toMatchObject({ estimate: 30 })
    expect(boards.board.value.relations).toHaveLength(1)
    expect(day.plan.value?.items.map((i) => i.text)).toEqual(['Write proposal'])
  })

  it('in the Day view, adds to the open board when that is the Todos board', async () => {
    const { bar, boards, boardRepo, ctx } = await setup()
    await boardRepo.save({ ...createBoard(ctx, 'Todos'), id: TODOS_BOARD_ID })
    await boards.open(TODOS_BOARD_ID)
    expect(bar.target('TODO: x', 'day')).toMatchObject({ boardId: TODOS_BOARD_ID, standalone: false })
    await bar.submit('TODO: x', 'day')
    expect(noteNamed(boards.board.value.notes, 'x')).toBeDefined()
  })

  it('keeps a Day-view todo when the Todos board is opened at the same time', async () => {
    const { bar, boards, boardRepo, day } = await setup()
    // The write is still on its way when the board is opened.
    const save = gate()
    boardRepo.saveGate = save.promise
    const submitted = bar.submit('TODO: Call dentist ~5m', 'day')
    const opened = boards.open(TODOS_BOARD_ID)
    await new Promise((r) => setTimeout(r))
    boardRepo.saveGate = null
    save.open()
    await Promise.all([submitted, opened])
    expect(boards.board.value.id).toBe(TODOS_BOARD_ID)
    expect(noteNamed(boards.board.value.notes, 'Call dentist')).toMatchObject({ labels: ['todo'], estimate: 5 })
    expect(noteNamed(boardRepo.stored.get(TODOS_BOARD_ID)?.notes, 'Call dentist')).toBeDefined()
    expect(day.plan.value?.items.map((i) => i.text)).toEqual(['Call dentist'])

    // A later edit on the open Todos board saves the note with it.
    boards.renameBoard('Todos!')
    await boards.whenSaved()
    expect(noteNamed(boardRepo.stored.get(TODOS_BOARD_ID)?.notes, 'Call dentist')).toBeDefined()
  })

  it('keeps a Day-view todo typed while the Todos board is opening', async () => {
    const { bar, boards, boardRepo, ctx } = await setup()
    await boardRepo.save({ ...createBoard(ctx, 'Todos'), id: TODOS_BOARD_ID })
    const opened = boards.open(TODOS_BOARD_ID)
    const submitted = bar.submit('TODO: Call dentist ~5m', 'day')
    await Promise.all([submitted, opened])
    await boards.whenSaved()
    expect(noteNamed(boards.board.value.notes, 'Call dentist')).toBeDefined()
    expect(noteNamed(boardRepo.stored.get(TODOS_BOARD_ID)?.notes, 'Call dentist')).toBeDefined()
  })

  it('in the Day view, makes text typed without TODO: a todo on Todos and today', async () => {
    const { bar, boards, boardRepo, day, work } = await setup()
    const r = await bar.submit('Call dentist ~5m', 'day')
    expect(r.target.boardId).toBe(TODOS_BOARD_ID)
    expect(noteNamed(boardRepo.stored.get(TODOS_BOARD_ID)?.notes, 'Call dentist')).toMatchObject({ labels: ['todo'], estimate: 5 })
    expect(day.plan.value?.items.map((i) => i.text)).toEqual(['Call dentist'])

    // With an @ link only the first, new node becomes the todo.
    await bar.submit('Write proposal -> @better logging', 'day')
    expect(noteNamed(boards.board.value.notes, 'Write proposal')).toMatchObject({ labels: ['todo'] })
    expect(boards.board.value.notes.find((n) => n.text === 'better logging')?.labels).toBeUndefined()
    expect(day.plan.value?.items.map((i) => i.text)).toEqual(['Call dentist', 'Write proposal'])
    expect(boards.board.value.id).toBe(work.id)
  })

  it('reads Day-view text as a todo only where that is meant', async () => {
    const { work } = await setup()
    expect(dayInput(work, 'Call dentist', 'day')).toBe('TODO: Call dentist')
    expect(dayInput(work, 'why so slow? ~15m', 'day')).toBe('TODO: why so slow? ~15m')
    expect(dayInput(work, 'Call dentist', 'canvas')).toBe('Call dentist')
    // Already a todo somewhere, a command, nothing typed, or an @reference first: as typed.
    expect(dayInput(work, 'a -> TODO: b', 'day')).toBe('a -> TODO: b')
    expect(dayInput(work, '/now pr', 'day')).toBe('/now pr')
    expect(dayInput(work, '   ', 'day')).toBe('   ')
    expect(dayInput(work, '@better logging -> idea', 'day')).toBe('@better logging -> idea')
    // With an @ link, a first node that is already on the board stays as it is.
    expect(dayInput(work, 'better logging -> @better', 'day')).toBe('better logging -> @better')
    expect(dayInput(work, 'idea -> @better', 'day')).toBe('TODO: idea -> @better')
  })

  it('keeps the note and warns when today can’t take it', async () => {
    const { bar, boards, day } = await setup()
    day.addTyped = async () => 'Today’s plan isn’t loaded: server down'
    const r = await bar.submit('TODO: Review PR ~20m', 'canvas')
    expect(r.warning).toBe('Added, but not to today: Today’s plan isn’t loaded: server down')
    expect(noteNamed(boards.board.value.notes, 'Review PR')).toBeDefined()
  })

  it('refuses a relation the Todos board doesn’t know, and writes nothing', async () => {
    const { bar, boardRepo } = await setup()
    await expect(bar.submit('TODO: a -frobs> b', 'day')).rejects.toThrow(DomainError)
    expect(boardRepo.stored.has(TODOS_BOARD_ID)).toBe(false)
  })

  it('previews against the Todos board once it has been read', async () => {
    const { bar, ctx, boardRepo } = await setup()
    const t = bar.target('anything', 'day')
    expect(bar.boardFor(t).notes).toEqual([])
    // Previewing doesn't pretend the board was read, and keeps the same empty board.
    expect(bar.todosBoard.value).toBeNull()
    expect(bar.boardFor(t)).toBe(bar.boardFor(t))
    const stored = applyChain({ ...createBoard(ctx, 'Todos'), id: TODOS_BOARD_ID }, { nodes: [{ kind: 'new', text: 'Call dentist', labels: ['todo'] }], links: [] }, ctx).board
    await boardRepo.save(stored)
    await bar.loadTodosBoard()
    expect(bar.boardFor(t).notes.map((n) => n.text)).toEqual(['Call dentist'])
  })
})

describe('bar commands', () => {
  it('runs /now, /next, /done and /stop on today, and sends /today and /wrap to their screens', async () => {
    const { bar, boardRepo, actions, day } = await setup()
    await bar.submit('TODO: Review PR ~20m', 'canvas')
    await bar.submit('TODO: Call dentist ~5m', 'canvas')
    expect(await bar.command({ name: 'now', arg: 'pr' })).toEqual({ error: null })
    expect(day.running.value?.text).toBe('Review PR')
    expect(await bar.command({ name: 'next', arg: '' })).toEqual({ error: null })
    expect(day.running.value?.text).toBe('Call dentist')
    expect(await bar.command({ name: 'done', arg: '' })).toEqual({ error: null })
    await actions.whenWritten()
    const work = [...boardRepo.stored.values()].find((b) => b.name === 'Work')!
    expect(noteNamed(work.notes, 'Call dentist') && (work.notes.find((n) => n.text === 'Call dentist')!.labels ?? [])).not.toContain('todo')
    // The next one is the todo stopped by /next.
    expect(day.running.value?.text).toBe('Review PR')
    expect(await bar.command({ name: 'stop', arg: '' })).toEqual({ error: null })
    expect((await bar.command({ name: 'stop', arg: '' })).error).toMatch(/No timer/)
    expect((await bar.command({ name: 'now', arg: 'zzz' })).error).toMatch(/No open todo/)
    expect(await bar.command({ name: 'today', arg: '' })).toEqual({ error: null, open: 'day' })
    expect(await bar.command({ name: 'wrap', arg: '' })).toEqual({ error: null, open: 'review' })
  })
})
