import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import {
  addItem,
  applyChain,
  createBoard,
  createDay,
  planBlock,
  runningItem,
  startItem,
  TODOS_BOARD_ID,
  type Board,
  type Context,
  type DayPlan,
  type TodoRef,
} from '../../domain'
import { createBoardStore } from './boardStore'
import { createDayStore } from './dayStore'
import { FakeBoardRepo, FakeDayRepo, gate } from './fakeRepos'
import { createTodoActions } from './todoActions'

/** A context whose clock reads a local time, so tests pass in any time zone. */
function clockAt(y: number, m: number, d: number, h = 10, min = 0): Context & { set(date: Date): void } {
  let now = new Date(y, m - 1, d, h, min)
  let n = 0
  return {
    newId: () => `id${++n}`,
    now: () => now.toISOString(),
    set(date: Date) {
      now = date
    },
  }
}

/** Stores a board with one note per text; texts starting with `TODO:` are todos. */
async function storeBoard(repo: FakeBoardRepo, ctx: Context, name: string, texts: string[], id?: string) {
  let board: Board = { ...createBoard(ctx, name), ...(id ? { id } : {}) }
  const ids: string[] = []
  for (const t of texts) {
    const todo = t.startsWith('TODO: ')
    const r = applyChain(board, { nodes: [{ kind: 'new', text: todo ? t.slice(6) : t, ...(todo ? { labels: ['todo' as const] } : {}) }], links: [] }, ctx)
    board = r.board
    ids.push(r.createdNoteIds[0]!)
  }
  await repo.save(board)
  return { board, refs: ids.map((noteId): TodoRef => ({ boardId: board.id, noteId })) }
}

async function setup(ctx: Context) {
  const boardRepo = new FakeBoardRepo()
  const dayRepo = new FakeDayRepo(boardRepo)
  const boards = createBoardStore(boardRepo, ctx)
  const actions = createTodoActions(boards, boardRepo)
  const day = createDayStore(dayRepo, boards, actions, ctx)
  return { boardRepo, dayRepo, boards, actions, day }
}

const texts = (p: DayPlan | null | undefined) => p?.items.map((i) => i.text)

describe('dayStore', () => {
  it('creates today empty when there is no earlier day, and saves it', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo } = await setup(ctx)
    await day.load()
    expect(day.loadState.value).toBe('ready')
    expect(day.plan.value?.date).toBe('2026-12-05')
    await day.whenSaved()
    expect(dayRepo.days.has('2026-12-05')).toBe(true)
  })

  it('creates today by carrying over the most recent earlier day', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: open one', 'closed one', 'TODO: unticked'])
    let prev = createDay('2026-12-02')
    for (const [i, ref] of refs.entries()) prev = addItem(prev, ref, ['open one', 'closed one', 'unticked'][i]!, ctx)
    prev = planBlock(prev, prev.items[0]!.id, 600, 30)
    prev = { ...prev, items: prev.items.map((i) => (i.text === 'unticked' ? { ...i, carry: false } : i)) }
    dayRepo.days.set('2026-12-02', prev)
    dayRepo.days.set('2026-11-30', addItem(createDay('2026-11-30'), refs[1]!, 'older', ctx))

    await day.load()
    expect(texts(day.plan.value)).toEqual(['open one'])
    expect(day.plan.value?.items[0]).toMatchObject({ block: null, carriedFrom: '2026-12-02' })
    await day.whenSaved()
    expect(texts(dayRepo.days.get('2026-12-05'))).toEqual(['open one'])
  })

  it('loads an existing day as it is', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    dayRepo.days.set('2026-12-05', addItem(createDay('2026-12-05'), refs[0]!, 'a', ctx))
    dayRepo.days.set('2026-12-04', addItem(createDay('2026-12-04'), refs[0]!, 'never carried', ctx))
    await day.load()
    expect(texts(day.plan.value)).toEqual(['a'])
    expect(dayRepo.saves).toHaveLength(0)
  })

  it('groups the backlog by board, Todos first, and leaves out what is on today', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, boardRepo } = await setup(ctx)
    await storeBoard(boardRepo, ctx, 'Zeta', ['TODO: z1'])
    await storeBoard(boardRepo, ctx, 'Alpha', ['TODO: a1', 'plain note', 'TODO: a2'])
    await storeBoard(boardRepo, ctx, 'Todos', ['TODO: t1'], TODOS_BOARD_ID)
    await day.load()
    expect(day.backlog.value.map((g) => [g.boardName, g.entries.map((e) => e.text)])).toEqual([
      ['Todos', ['t1']],
      ['Alpha', ['a1', 'a2']],
      ['Zeta', ['z1']],
    ])
    day.addToday(day.backlog.value[1]!.entries[0]!.ref)
    expect(day.backlog.value[1]!.entries.map((e) => e.text)).toEqual(['a2'])
  })

  it('uses the open board’s live notes instead of its index entries', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, boards, boardRepo } = await setup(ctx)
    const { board } = await storeBoard(boardRepo, ctx, 'Live', ['TODO: stored'])
    await boards.load(board.id)
    await day.load()
    boards.addChain({ nodes: [{ kind: 'new', text: 'typed just now', labels: ['todo'] }], links: [] })
    // Not saved yet, so the index can't know it; the backlog does.
    expect(day.backlog.value[0]!.entries.map((e) => e.text)).toEqual(['stored', 'typed just now'])
  })

  it('plans with the estimate, moves, resizes, unplans and plans the next free slot', async () => {
    const ctx = clockAt(2026, 12, 5, 9, 50)
    const { day, boards, boardRepo } = await setup(ctx)
    const { board, refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b', 'TODO: c'])
    await boards.load(board.id)
    boards.setNoteEstimate(refs[0]!.noteId, 20)
    await day.load()

    day.planAt(refs[0]!, 630)
    const a = () => day.plan.value!.items[0]!
    expect(a().block).toEqual({ start: 630, minutes: 20 })
    day.move(a().id, 660)
    expect(a().block?.start).toBe(660)
    day.unplan(a().id)
    expect(a().block).toBeNull()

    // No estimate: the default length, and the resize becomes the estimate.
    expect(day.planNext(refs[1]!)).toBe(true)
    const b = day.plan.value!.items[1]!
    expect(b.block).toEqual({ start: 600, minutes: 30 })
    day.resize(b.id, 45)
    expect(day.plan.value!.items[1]!.block?.minutes).toBe(45)
    expect(boards.board.value.notes.find((n) => n.id === refs[1]!.noteId)?.estimate).toBe(45)
    expect(day.estimateOf(refs[1]!)).toBe(45)

    // The next free slot skips the busy block.
    day.planNext(refs[2]!)
    expect(day.plan.value!.items[2]!.block?.start).toBe(645)
  })

  it('extends a block for the reminder’s +15m without touching the estimate', async () => {
    const ctx = clockAt(2026, 12, 5, 9, 50)
    const { day, boards, boardRepo } = await setup(ctx)
    const { board, refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await boards.load(board.id)
    await day.load()
    day.planAt(refs[0]!, 600)
    const a = () => day.plan.value!.items[0]!
    day.extend(a().id, 15)
    expect(a().block).toEqual({ start: 600, minutes: 45 })
    expect(boards.board.value.notes[0]!.estimate).toBeUndefined()
    day.unplan(a().id)
    day.extend(a().id, 15) // unplanned: nothing to extend
    expect(a().block).toBeNull()
  })

  it('queues saves and retries a failed one', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b', 'TODO: c'])
    await day.load()
    await day.whenSaved()
    dayRepo.saves = []
    for (const r of refs) day.addToday(r)
    await day.whenSaved()
    // The first change saves at once; the two made during it are saved together after it.
    expect(dayRepo.saves.map((p) => p.items.length)).toEqual([1, 3])

    dayRepo.failSaves = true
    day.planAt(refs[0]!, 600)
    await day.whenSaved()
    expect(day.saveState.value).toBe('failed')
    dayRepo.failSaves = false
    await day.retrySave()
    expect(day.saveState.value).toBe('saved')
    expect(dayRepo.days.get('2026-12-05')?.items[0]?.block?.start).toBe(600)
  })

  it('marks items done when the label goes, open when it is back, and deleted when the note goes', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, boards, boardRepo, dayRepo } = await setup(ctx)
    const open = await storeBoard(boardRepo, ctx, 'Open', ['TODO: here', 'TODO: deleted here'])
    const other = await storeBoard(boardRepo, ctx, 'Other', ['TODO: there', 'TODO: gone there'])
    let plan = createDay('2026-12-05')
    for (const [ref, t] of [
      [open.refs[0]!, 'here'],
      [open.refs[1]!, 'deleted here'],
      [other.refs[0]!, 'there'],
      [other.refs[1]!, 'gone there'],
    ] as const)
      plan = addItem(plan, ref, t, ctx)
    dayRepo.days.set('2026-12-05', plan)
    await boards.load(open.board.id)
    await day.load()
    const state = (i: number) => day.itemState(day.plan.value!.items[i]!)
    expect([0, 1, 2, 3].map(state)).toEqual(['open', 'open', 'open', 'open'])

    // On the open board: live, without a refresh.
    boards.setNoteLabels(open.refs[0]!.noteId, [])
    boards.deleteNote(open.refs[1]!.noteId)
    await nextTick()
    expect([state(0), state(1)]).toEqual(['done', 'deleted'])
    boards.setNoteLabels(open.refs[0]!.noteId, ['todo'])
    await nextTick()
    expect(state(0)).toBe('open')

    // On another board: picked up by the next refresh, by looking at that board.
    const b = boardRepo.stored.get(other.board.id)!
    await boardRepo.save({
      ...b,
      notes: b.notes.filter((n) => n.id !== other.refs[1]!.noteId).map((n) => ({ ...n, labels: [], text: 'there, renamed' })),
    })
    await day.refresh()
    expect([state(2), state(3)]).toEqual(['done', 'deleted'])
    expect(day.plan.value!.items[2]!.text).toBe('there, renamed')
  })

  it('marks a todo on another board done through its label', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, boardRepo, actions } = await setup(ctx)
    const { board, refs } = await storeBoard(boardRepo, ctx, 'Other', ['TODO: a'])
    await day.load()
    day.addToday(refs[0]!)
    await day.markDone(refs[0]!)
    await actions.whenWritten()
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('done')
    expect(boardRepo.stored.get(board.id)!.notes[0]!.labels).toBeUndefined()
    expect(day.backlog.value).toEqual([])
  })

  it('takes a refetched plan unless it has unsaved changes, and reloads on a new day', async () => {
    const ctx = clockAt(2026, 12, 5, 23, 50)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
    await day.load()
    await day.whenSaved()
    // Another device adds a todo.
    dayRepo.days.set('2026-12-05', addItem(dayRepo.days.get('2026-12-05')!, refs[0]!, 'a', ctx))
    await day.refresh()
    expect(texts(day.plan.value)).toEqual(['a'])

    // A local change not yet saved is kept.
    dayRepo.failSaves = true
    day.addToday(refs[1]!)
    await day.whenSaved()
    await day.refresh()
    expect(texts(day.plan.value)).toEqual(['a', 'b'])
    dayRepo.failSaves = false
    await day.retrySave()

    ctx.set(new Date(2026, 11, 6, 0, 5))
    await day.refresh()
    expect(day.plan.value?.date).toBe('2026-12-06')
    expect(day.plan.value?.items.map((i) => i.carriedFrom)).toEqual(['2026-12-05', '2026-12-05'])
  })

  it('keeps a change whose save was still running when a refresh started', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await day.load()
    await day.whenSaved()

    const save = gate()
    dayRepo.saveGate = save.promise
    day.addToday(refs[0]!)
    dayRepo.saveGate = null
    // The refresh reads the day before the save lands, and gets its answer after.
    const load = gate()
    dayRepo.loadGate = load.promise
    const refreshing = day.refresh()
    dayRepo.loadGate = null
    save.open()
    await day.whenSaved()
    load.open()
    await refreshing
    expect(texts(day.plan.value)).toEqual(['a'])
    expect(texts(dayRepo.days.get('2026-12-05'))).toEqual(['a'])
  })

  it('takes the other device’s day when both start the same day at once', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { dayRepo, boardRepo, day: first } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    const otherBoards = createBoardStore(boardRepo, ctx)
    const second = createDayStore(dayRepo, otherBoards, createTodoActions(otherBoards, boardRepo), ctx)

    // The second device finds no day, but only hears so late.
    const load = gate()
    dayRepo.loadGate = load.promise
    const secondLoading = second.load()
    dayRepo.loadGate = null
    // Meanwhile the first creates today and puts a todo on it.
    await first.load()
    first.addToday(refs[0]!)
    await first.whenSaved()
    load.open()
    await secondLoading
    await second.whenSaved()

    expect(texts(dayRepo.days.get('2026-12-05'))).toEqual(['a'])
    expect(texts(second.plan.value)).toEqual(['a'])
    expect(second.saveState.value).toBe('saved')
  })

  it('saves yesterday’s unsaved change at rollover and carries over from it', async () => {
    const ctx = clockAt(2026, 12, 5, 23, 50)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
    await day.load()
    await day.whenSaved()
    dayRepo.failSaves = true
    day.addToday(refs[0]!)
    await day.whenSaved()
    expect(day.saveState.value).toBe('failed')

    // Midnight; the API is back. The failed save is retried before today starts.
    dayRepo.failSaves = false
    ctx.set(new Date(2026, 11, 6, 0, 5))
    await day.refresh()
    expect(texts(dayRepo.days.get('2026-12-05'))).toEqual(['a'])
    expect(day.plan.value?.date).toBe('2026-12-06')
    expect(texts(day.plan.value)).toEqual(['a'])

    // Still failing at the next midnight: today carries over from the plan here.
    await day.whenSaved()
    dayRepo.failSaves = true
    day.addToday(refs[1]!)
    await day.whenSaved()
    ctx.set(new Date(2026, 11, 7, 0, 5))
    await day.refresh()
    expect(texts(dayRepo.days.get('2026-12-06'))).toEqual(['a'])
    expect(day.plan.value?.date).toBe('2026-12-07')
    expect(texts(day.plan.value)).toEqual(['a', 'b'])
  })

  it('doesn’t read boards again for items that are done', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { dayRepo, boardRepo, boards, actions } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    const reads: string[] = []
    const day = createDayStore(dayRepo, boards, { ...actions, readBoard: (id) => (reads.push(id), actions.readBoard(id)) }, ctx)
    await day.load()
    day.addToday(refs[0]!)
    await day.markDone(refs[0]!)
    await actions.whenWritten()
    reads.length = 0
    await day.refresh()
    await day.refresh()
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('done')
    expect(reads).toEqual([])
  })

  it('addTyped says why when today can’t be loaded, and adds nothing', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: Call dentist'])
    const loadDay = dayRepo.loadDay.bind(dayRepo)
    dayRepo.loadDay = async () => {
      throw new Error('server down')
    }
    const failed = await day.addTyped([{ ref: refs[0]!, text: 'Call dentist', boardName: 'Work', at: 600 }])
    expect(failed).toBe('Today’s plan isn’t loaded: server down')
    expect(day.plan.value).toBeNull()
    expect(dayRepo.saves).toEqual([])

    // Once the server is back, the next one loads today first and lands.
    dayRepo.loadDay = loadDay
    expect(await day.addTyped([{ ref: refs[0]!, text: 'Call dentist', boardName: 'Work', at: 600 }])).toBeNull()
    expect(day.plan.value?.items).toMatchObject([{ text: 'Call dentist', block: { start: 600, minutes: 30 } }])
  })

  it('addTyped with nothing to add does nothing', async () => {
    const ctx = clockAt(2026, 12, 5)
    const { day, dayRepo } = await setup(ctx)
    expect(await day.addTyped([])).toBeNull()
    expect(day.loadState.value).toBe('idle')
    expect(dayRepo.saves).toEqual([])
  })
})

describe('dayStore: the timer', () => {
  const sessions = (p: DayPlan | null | undefined, text: string) => p?.items.find((i) => i.text === text)?.sessions

  it('switching closes the previous session at the same instant, and stop closes it', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boardRepo, dayRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
    await day.load()
    expect(await day.start(refs[0]!)).toBeNull()
    expect(day.running.value?.text).toBe('a')
    ctx.set(new Date(2026, 11, 5, 9, 20))
    // b is in the backlog: starting it puts it on today.
    expect(await day.start(refs[1]!)).toBeNull()
    expect(day.running.value?.text).toBe('b')
    const t = (h: number, m: number) => new Date(2026, 11, 5, h, m).toISOString()
    expect(sessions(day.plan.value, 'a')).toEqual([{ start: t(9, 0), end: t(9, 20) }])
    expect(sessions(day.plan.value, 'b')).toEqual([{ start: t(9, 20), end: null }])
    expect(await day.stop()).toBeNull()
    expect(day.running.value).toBeUndefined()
    expect(await day.stop()).toMatch(/No timer/)
    await day.whenSaved()
    expect(runningItem(dayRepo.days.get('2026-12-05')!)).toBeUndefined()
  })

  it('keeps the timer running across a reload and on a second device', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boardRepo, dayRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await day.load()
    await day.start(refs[0]!)
    await day.whenSaved()
    const boards = createBoardStore(boardRepo, ctx)
    const again = createDayStore(dayRepo, boards, createTodoActions(boards, boardRepo), ctx)
    await again.load()
    expect(again.running.value?.text).toBe('a')
  })

  it('two devices starting at once: the second sees the first’s timer and closes it at its own start', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day: a, boardRepo, dayRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: one', 'TODO: two', 'TODO: three'])
    const boards = createBoardStore(boardRepo, ctx)
    const b = createDayStore(dayRepo, boards, createTodoActions(boards, boardRepo), ctx)
    await a.load()
    await b.load()
    expect(await a.start(refs[0]!)).toBeNull()
    await a.whenSaved()
    // b still shows the plan without a's timer; starting fetches it first.
    ctx.set(new Date(2026, 11, 5, 9, 5))
    expect(await b.start(refs[1]!)).toBeNull()
    await b.whenSaved()
    const t = (m: number) => new Date(2026, 11, 5, 9, m).toISOString()
    const stored = dayRepo.days.get('2026-12-05')!
    expect(sessions(stored, 'one')).toEqual([{ start: t(0), end: t(5) }])
    expect(runningItem(stored)?.text).toBe('two')

    // With a change of b's own still saving, the fetched plan isn't taken, but a's timer is kept.
    ctx.set(new Date(2026, 11, 5, 9, 10))
    expect(await a.start(refs[0]!)).toBeNull()
    await a.whenSaved()
    const held = gate()
    dayRepo.saveGate = held.promise
    b.addToday(refs[2]!)
    ctx.set(new Date(2026, 11, 5, 9, 15))
    const starting = b.start(refs[2]!)
    held.open()
    dayRepo.saveGate = null
    expect(await starting).toBeNull()
    await b.whenSaved()
    const after = dayRepo.days.get('2026-12-05')!
    expect(sessions(after, 'one')).toEqual([{ start: t(0), end: t(5) }, { start: t(10), end: t(15) }])
    expect(runningItem(after)?.text).toBe('three')
  })

  it('stops the timer when its todo is done on another device', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boardRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await day.load()
    await day.start(refs[0]!)
    await day.whenSaved()
    // Only the note changes there: the label goes on its board.
    const boards = createBoardStore(boardRepo, ctx)
    const other = createTodoActions(boards, boardRepo)
    await other.setDone(refs[0]!, true)
    await other.whenWritten()
    ctx.set(new Date(2026, 11, 5, 9, 30))
    await day.refresh()
    expect(day.running.value).toBeUndefined()
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('done')
  })

  it('a finish that can’t mark the note done is rolled back, and its timer runs again', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { dayRepo, boards, boardRepo, actions } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    const day = createDayStore(dayRepo, boards, { ...actions, setDone: () => Promise.reject(new Error('offline')) }, ctx)
    await day.load()
    await day.start(refs[0]!)
    expect(await day.finish(refs[0]!)).toMatch(/Marking it done failed: offline/)
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('open')
    expect(day.running.value?.text).toBe('a')
    expect(day.undoable.value).toBeNull()
  })

  it('Undo after ✓ on a running todo starts its timer again', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boardRepo, actions } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
    await day.load()
    await day.start(refs[0]!)
    await day.markDone(refs[0]!)
    expect(day.running.value).toBeUndefined()
    await day.reopen(refs[0]!)
    expect(day.running.value?.text).toBe('a')
    // A todo that wasn't running stays stopped.
    await day.addToday(refs[1]!)
    await day.stop()
    await day.markDone(refs[1]!)
    await day.reopen(refs[1]!)
    await actions.whenWritten()
    expect(day.running.value).toBeUndefined()
  })

  it('/done removes the label on another board and starts the next todo; Undo puts it back', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boards, boardRepo, actions } = await setup(ctx)
    const other = await storeBoard(boardRepo, ctx, 'Other', ['TODO: review pr'])
    const open = await storeBoard(boardRepo, ctx, 'Open', ['TODO: write docs'])
    await boards.load(open.board.id)
    await day.load()
    day.addToday(other.refs[0]!)
    day.addToday(open.refs[0]!)
    await day.start(other.refs[0]!)
    expect(await day.doneAndNext()).toBeNull()
    await actions.whenWritten()
    expect((await boardRepo.load(other.board.id)).notes[0]!.labels ?? []).not.toContain('todo')
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('done')
    expect(day.running.value?.text).toBe('write docs')
    expect(day.undoable.value?.text).toBe('review pr')

    await day.reopen(other.refs[0]!)
    await actions.whenWritten()
    expect((await boardRepo.load(other.board.id)).notes[0]!.labels).toContain('todo')
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('open')
    expect(day.undoable.value).toBeNull()
    // Still open after a refresh, now that the index has it again.
    await day.refresh()
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('open')
  })

  it('refuses to start a done todo, and /next skips what just ran', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boardRepo, actions } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
    await day.load()
    day.addToday(refs[0]!)
    day.addToday(refs[1]!)
    await day.finish(refs[0]!)
    await actions.whenWritten()
    expect(await day.start(refs[0]!)).toMatch(/done/)
    expect(await day.startNext()).toBeNull()
    expect(day.running.value?.text).toBe('b')
    expect(await day.startNext()).toMatch(/Nothing else/)
    expect(day.running.value).toBeUndefined()
  })

  it('/now ranks today and the backlog by match, today breaking ties, and finds an @note on the open board', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boards, boardRepo } = await setup(ctx)
    const work = await storeBoard(boardRepo, ctx, 'Work', ['TODO: Review PR', 'TODO: Improve sprint', 'better logging'])
    await boards.load(work.board.id)
    await day.load()
    day.addToday(work.refs[1]!)
    // "pr" starts a word in the backlog's "Review PR", but is only inside today's "Improve sprint".
    expect(day.findTodo('pr')).toEqual({ ref: work.refs[0], text: 'Review PR' })
    expect(day.findTodo('review')).toEqual({ ref: work.refs[0], text: 'Review PR' })
    // An equal match: today's wins.
    expect(day.findTodo('e')).toEqual({ ref: work.refs[1], text: 'Improve sprint' })
    expect(day.findTodo('nothing like it')).toMatch(/No open todo/)
    expect(day.findTodo('better logging', true)).toMatch(/isn’t a todo/)
    expect(await day.startMatching('Review PR', true)).toBeNull()
    expect(day.running.value?.text).toBe('Review PR')
    expect(await day.startMatching('')).toBeNull()
    expect(day.running.value?.text).toBe('Improve sprint')
  })

  it('stops the timer when the running todo’s note is deleted', async () => {
    const ctx = clockAt(2026, 12, 5, 9)
    const { day, boards, boardRepo } = await setup(ctx)
    const { board, refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await boards.load(board.id)
    await day.load()
    await day.start(refs[0]!)
    boards.deleteNote(refs[0]!.noteId)
    await nextTick()
    expect(day.running.value).toBeUndefined()
    expect(day.itemState(day.plan.value!.items[0]!)).toBe('deleted')
  })

  it('splits the timer at midnight with the app open', async () => {
    const ctx = clockAt(2026, 12, 4, 23, 30)
    const { day, boardRepo, dayRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await day.load()
    await day.start(refs[0]!)
    ctx.set(new Date(2026, 11, 5, 0, 0, 30))
    await day.refresh()
    await day.whenSaved()
    expect(day.plan.value?.date).toBe('2026-12-05')
    expect(day.running.value?.text).toBe('a')
    expect(sessions(day.plan.value, 'a')).toEqual([{ start: new Date(2026, 11, 5).toISOString(), end: null }])
    expect(runningItem(dayRepo.days.get('2026-12-04')!)).toBeUndefined()
    expect(sessions(dayRepo.days.get('2026-12-04'), 'a')![0]!.end).toBe(new Date(2026, 11, 4, 23, 59, 59, 999).toISOString())
    expect(runningItem(dayRepo.days.get('2026-12-05')!)?.text).toBe('a')
    expect(day.alert.value).toBeNull()
  })

  it('goes on with the timer in the day another device made first at midnight, or says it stopped', async () => {
    for (const carried of [true, false]) {
      const ctx = clockAt(2026, 12, 4, 23, 30)
      const { day, boardRepo, dayRepo } = await setup(ctx)
      const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
      await day.load()
      await day.start(refs[0]!)
      ctx.set(new Date(2026, 11, 5, 0, 0, 30))
      // The other device stores today between our read (nothing yet) and our first save.
      let theirs = addItem(createDay('2026-12-05'), refs[1]!, 'b', ctx)
      if (carried) theirs = addItem(theirs, refs[0]!, 'a', ctx)
      const load = dayRepo.loadDay.bind(dayRepo)
      dayRepo.loadDay = async (date) => {
        if (date !== '2026-12-05' || dayRepo.days.has(date)) return load(date)
        dayRepo.days.set(date, theirs)
        return null
      }
      await day.refresh()
      await day.whenSaved()
      const stored = dayRepo.days.get('2026-12-05')!
      expect(texts(stored)).toEqual(carried ? ['b', 'a'] : ['b'])
      if (carried) {
        expect(runningItem(stored)?.text).toBe('a')
        expect(sessions(stored, 'a')).toEqual([{ start: new Date(2026, 11, 5).toISOString(), end: null }])
        expect(day.alert.value).toBeNull()
      } else {
        expect(runningItem(stored)).toBeUndefined()
        expect(day.alert.value).toMatch(/Timer stopped at midnight: “a”/)
      }
      expect(runningItem(dayRepo.days.get('2026-12-04')!)).toBeUndefined()
    }
  })

  it('stops the timer at midnight when the new day is noticed late (the laptop slept)', async () => {
    const ctx = clockAt(2026, 12, 4, 23, 30)
    const { day, boardRepo, dayRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    await day.load()
    await day.start(refs[0]!)
    ctx.set(new Date(2026, 11, 5, 7, 15))
    await day.refresh()
    await day.whenSaved()
    expect(day.plan.value?.date).toBe('2026-12-05')
    expect(day.running.value).toBeUndefined()
    expect(day.plan.value!.items[0]!.priorMinutes).toBe(30)
    expect(runningItem(dayRepo.days.get('2026-12-04')!)).toBeUndefined()
    expect(day.alert.value).toMatch(/stopped at midnight/)
  })

  it('closes a timer left running overnight with the app closed, and says so', async () => {
    const ctx = clockAt(2026, 12, 4, 22)
    const { day, boardRepo, dayRepo } = await setup(ctx)
    const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
    const added = addItem(createDay('2026-12-04'), refs[0]!, 'a', ctx)
    const yesterday = startItem(added, added.items[0]!.id, ctx)
    dayRepo.days.set('2026-12-04', yesterday)
    ctx.set(new Date(2026, 11, 5, 8))
    await day.load()
    await day.whenSaved()
    expect(runningItem(dayRepo.days.get('2026-12-04')!)).toBeUndefined()
    expect(day.running.value).toBeUndefined()
    expect(day.plan.value!.items[0]!.priorMinutes).toBe(120)
    expect(day.alert.value).toMatch(/“a” was still running and stopped at midnight/)
  })

  describe('the end-of-day review', () => {
    it('respects an unticked carry when the next day is created', async () => {
      const ctx = clockAt(2026, 12, 4, 17, 30)
      const { day, boardRepo, dayRepo, boards, actions } = await setup(ctx)
      const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: keep', 'TODO: drop', 'TODO: finished'])
      await day.load()
      for (const r of refs) day.addToday(r)
      await day.markDone(refs[2]!)
      day.setCarry(day.plan.value!.items[1]!.id, false)
      day.wrap()
      await day.whenSaved()
      expect(dayRepo.days.get('2026-12-04')!.items[1]!.carry).toBe(false)

      // The next morning, after a reload.
      ctx.set(new Date(2026, 11, 5, 8))
      const morning = createDayStore(dayRepo, boards, actions, ctx)
      await morning.load()
      expect(texts(morning.plan.value)).toEqual(['keep'])
      // Not carried, it is an ordinary open todo in the backlog.
      expect(morning.backlog.value[0]!.entries.map((e) => e.text)).toEqual(['drop'])
    })

    it('closing the day stops the timer and records when', async () => {
      const ctx = clockAt(2026, 12, 5, 17)
      const { day, boardRepo, dayRepo } = await setup(ctx)
      const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a'])
      await day.load()
      await day.start(refs[0]!)
      ctx.set(new Date(2026, 11, 5, 17, 30))
      day.wrap()
      await day.whenSaved()
      expect(day.running.value).toBeUndefined()
      const stored = dayRepo.days.get('2026-12-05')!
      expect(stored.wrappedAt).toBe(new Date(2026, 11, 5, 17, 30).toISOString())
      expect(runningItem(stored)).toBeUndefined()
      day.unwrap()
      expect(day.plan.value!.wrappedAt).toBeNull()
    })

    it('shows earlier days read-only, with ‹ › between the days that have a file', async () => {
      const ctx = clockAt(2026, 12, 5)
      const { day, boardRepo, dayRepo } = await setup(ctx)
      const { refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
      dayRepo.days.set('2026-12-01', addItem(createDay('2026-12-01'), refs[0]!, 'first', ctx))
      dayRepo.days.set('2026-12-03', addItem(createDay('2026-12-03'), refs[1]!, 'third', ctx))
      await day.openReview()
      expect(day.reviewPlan.value?.date).toBe('2026-12-05')
      expect(day.reviewReadOnly.value).toBe(false)
      expect(day.reviewNav.value).toEqual({ prev: '2026-12-03', next: null })

      expect(await day.viewDay('2026-12-03')).toBeNull()
      expect(texts(day.reviewPlan.value)).toEqual(['third'])
      expect(day.reviewReadOnly.value).toBe(true)
      expect(day.reviewNav.value).toEqual({ prev: '2026-12-01', next: '2026-12-05' })
      // Today's plan is untouched underneath.
      expect(day.plan.value?.date).toBe('2026-12-05')

      expect(await day.viewDay('2026-11-01')).toMatch(/no plan/)
      expect(await day.viewDay('2026-12-05')).toBeNull()
      expect(day.reviewReadOnly.value).toBe(false)
    })

    it('reads the estimate of a done todo from its board, and sees a deleted one', async () => {
      const ctx = clockAt(2026, 12, 5)
      const { day, boardRepo, boards } = await setup(ctx)
      const { board, refs } = await storeBoard(boardRepo, ctx, 'Work', ['TODO: a', 'TODO: b'])
      await boards.load(board.id)
      boards.setNoteEstimate(refs[0]!.noteId, 20)
      await boards.whenSaved()
      await day.load()
      day.addToday(refs[0]!)
      day.addToday(refs[1]!)
      await day.markDone(refs[0]!)
      // Another board is opened: the done todo is in no index any more.
      const other = await storeBoard(boardRepo, ctx, 'Other', ['x'])
      await boards.load(other.board.id)
      const stored = boardRepo.stored.get(board.id)!
      boardRepo.stored.set(board.id, { ...stored, notes: stored.notes.filter((n) => n.id !== refs[1]!.noteId) })
      await day.openReview()
      expect(day.reviewEstimateOf(refs[0]!)).toBe(20)
      expect(day.reviewGone(day.plan.value!.items[1]!)).toBe(true)
    })
  })
})
