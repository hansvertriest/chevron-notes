import { describe, expect, it } from 'vitest'
import type { Context } from './board'
import {
  actualMinutes,
  addItem,
  carryOver,
  closeAtEndOfDay,
  createDay,
  endOfDay,
  finishItem,
  isLocalDate,
  keepRunning,
  itemByRef,
  localDate,
  minuteOfDay,
  moveBlock,
  nextFreeSlot,
  nextItem,
  fitBlock,
  planBlock,
  reconcile,
  moveRefs,
  refreshText,
  repairSessions,
  removeItem,
  reopenItem,
  resizeBlock,
  runningItem,
  setCarry,
  summary,
  unwrapDay,
  wrapDay,
  runningMinutes,
  splitAtMidnight,
  startItem,
  startOfDay,
  stopRunning,
  unplan,
  unplannedItems,
  type DayPlan,
  type TodoRef,
} from './day'
import { formatClock, formatDuration, formatElapsed, formatSpan } from './duration'

/** An ISO instant at a local time of day, so the tests pass in any time zone. */
const at = (date: string, time: string) => {
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  return new Date(y!, m! - 1, d!, h!, mi!).toISOString()
}

/** A context whose clock the test moves. */
function clock(date = '2026-12-05', time = '09:00') {
  let n = 0
  let now = at(date, time)
  const ctx: Context = { newId: () => `item${++n}`, now: () => now }
  return { ctx, set: (t: string, d = date) => (now = at(d, t)) }
}

const ref = (noteId: string, boardId = 'b1'): TodoRef => ({ boardId, noteId })

/** A day with items for notes `a`, `b`, `c`, … with ids `item1`, `item2`, … */
function dayWith(ctx: Context, ...notes: string[]): DayPlan {
  return notes.reduce((p, n) => addItem(p, ref(n), n.toUpperCase(), ctx), createDay('2026-12-05'))
}

describe('dates', () => {
  it('knows real dates from look-alikes', () => {
    expect(isLocalDate('2026-12-05')).toBe(true)
    expect(isLocalDate('2028-02-29')).toBe(true)
    for (const bad of ['2026-02-30', '2026-13-01', '2026-1-5', '20261205', '../x', ''])
      expect(isLocalDate(bad)).toBe(false)
  })

  it('works in local time', () => {
    const d = new Date(2026, 11, 5, 23, 30)
    expect(localDate(d)).toBe('2026-12-05')
    expect(minuteOfDay(d)).toBe(23 * 60 + 30)
    expect(startOfDay('2026-12-05').getTime()).toBe(new Date(2026, 11, 5).getTime())
    expect(endOfDay('2026-12-31').getTime()).toBe(new Date(2027, 0, 1).getTime() - 1)
  })

  it('refuses to create a day for a date that does not exist', () => {
    expect(() => createDay('2026-02-30')).toThrow()
  })
})

describe('adding and planning', () => {
  it('holds each todo once and refreshes its text', () => {
    const { ctx } = clock()
    let plan = dayWith(ctx, 'a')
    plan = addItem(plan, ref('a'), 'again', ctx)
    expect(plan.items).toHaveLength(1)
    // The same note id on another board is another todo.
    plan = addItem(plan, ref('a', 'b2'), 'other', ctx)
    expect(plan.items).toHaveLength(2)
    plan = refreshText(plan, ref('a'), 'Renamed')
    expect(itemByRef(plan, ref('a'))!.text).toBe('Renamed')
    expect(plan.items[0]).toMatchObject({ block: null, sessions: [], doneAt: null, carry: true, priorMinutes: 0 })
  })

  it('follows todos whose notes moved to another board', () => {
    const { ctx } = clock()
    const plan = dayWith(ctx, 'a', 'b')
    const moved = moveRefs(plan, 'b1', 'b2', new Map([['a', 'x']]))
    expect(moved.items.map((i) => i.ref)).toEqual([ref('x', 'b2'), ref('b')])
    expect(moveRefs(plan, 'b2', 'b3', new Map([['a', 'x']]))).toBe(plan)
  })

  it('fitBlock gives the block as saved, so the bar can show it first', () => {
    // `~1h @23:30` is saved as 23:00–24:00, and `~5m @9:00` as 15 minutes.
    expect(fitBlock(23 * 60 + 30, 60)).toEqual({ start: 23 * 60, minutes: 60 })
    expect(fitBlock(9 * 60, 5)).toEqual({ start: 9 * 60, minutes: 15 })
    expect(fitBlock(11 * 60 + 10, 20)).toEqual({ start: 11 * 60 + 10, minutes: 20 })
  })

  it('keeps a block inside the day, at least 15 minutes long', () => {
    const { ctx } = clock()
    let plan = dayWith(ctx, 'a')
    plan = planBlock(plan, 'item1', 10 * 60 + 37, 20)
    expect(plan.items[0]!.block).toEqual({ start: 10 * 60 + 37, minutes: 20 })
    plan = moveBlock(plan, 'item1', 11 * 60)
    expect(plan.items[0]!.block).toEqual({ start: 11 * 60, minutes: 20 })
    plan = resizeBlock(plan, 'item1', 5)
    expect(plan.items[0]!.block!.minutes).toBe(15)
    plan = moveBlock(plan, 'item1', 23 * 60 + 55)
    expect(plan.items[0]!.block).toEqual({ start: 23 * 60 + 45, minutes: 15 })
    plan = resizeBlock(plan, 'item1', 60)
    expect(plan.items[0]!.block).toEqual({ start: 23 * 60, minutes: 60 })
    plan = unplan(plan, 'item1')
    expect(plan.items[0]!.block).toBeNull()
    expect(() => moveBlock(plan, 'item1', 600)).toThrow(/not planned/)
    expect(() => planBlock(plan, 'nope', 600, 30)).toThrow(/not on this day/)
    expect(removeItem(plan, 'item1').items).toEqual([])
  })

  it('keeps a typed start as given and gives a short estimate the minimum length', () => {
    const { ctx } = clock()
    const plan = planBlock(dayWith(ctx, 'a'), 'item1', 11 * 60 + 10, 5)
    expect(plan.items[0]!.block).toEqual({ start: 11 * 60 + 10, minutes: 15 })
  })

  it('plans 11:00 with a 20-minute estimate as 11:00–11:20', () => {
    const { ctx } = clock()
    const plan = planBlock(dayWith(ctx, 'a'), 'item1', 11 * 60, 20)
    expect(plan.items[0]!.block).toEqual({ start: 11 * 60, minutes: 20 })
  })

  it('never makes a block shorter than its estimate', () => {
    const { ctx } = clock()
    let plan = planBlock(dayWith(ctx, 'a'), 'item1', 9 * 60, 50)
    expect(plan.items[0]!.block).toEqual({ start: 9 * 60, minutes: 50 })
    plan = planBlock(plan, 'item1', 9 * 60, 20.2)
    expect(plan.items[0]!.block!.minutes).toBe(21)
  })

  it('lists carried unplanned items first', () => {
    const { ctx } = clock()
    let plan = dayWith(ctx, 'a', 'b', 'c')
    plan = { ...plan, items: plan.items.map((i) => (i.id === 'item3' ? { ...i, carriedFrom: '2026-12-04' } : i)) }
    plan = planBlock(plan, 'item1', 600, 30)
    expect(unplannedItems(plan).map((i) => i.id)).toEqual(['item3', 'item2'])
  })
})

describe('the timer', () => {
  it('runs on one item at most, and switching closes the previous session at the same instant', () => {
    const { ctx, set } = clock()
    let plan = dayWith(ctx, 'a', 'b')
    plan = startItem(plan, 'item1', ctx)
    expect(runningItem(plan)!.id).toBe('item1')
    expect(startItem(plan, 'item1', ctx)).toBe(plan)
    set('09:20')
    plan = startItem(plan, 'item2', ctx)
    expect(runningItem(plan)!.id).toBe('item2')
    expect(plan.items[0]!.sessions).toEqual([{ start: at('2026-12-05', '09:00'), end: at('2026-12-05', '09:20') }])
    expect(plan.items[1]!.sessions).toEqual([{ start: at('2026-12-05', '09:20'), end: null }])
    set('09:30')
    plan = stopRunning(plan, ctx)
    expect(runningItem(plan)).toBeUndefined()
    expect(stopRunning(plan, ctx)).toBe(plan)
  })

  it('sums sessions, counting a running one up to now', () => {
    const { ctx, set } = clock()
    let plan = dayWith(ctx, 'a')
    plan = startItem(plan, 'item1', ctx)
    set('09:10')
    plan = stopRunning(plan, ctx)
    set('10:00')
    plan = startItem(plan, 'item1', ctx)
    expect(actualMinutes(plan.items[0]!, at('2026-12-05', '10:05'))).toBe(15)
  })

  it('finishes an item, stopping its own timer but no other', () => {
    const { ctx, set } = clock()
    let plan = dayWith(ctx, 'a', 'b')
    plan = startItem(plan, 'item1', ctx)
    set('09:25')
    plan = finishItem(plan, 'item1', ctx)
    expect(plan.items[0]!.doneAt).toBe(at('2026-12-05', '09:25'))
    expect(runningItem(plan)).toBeUndefined()
    expect(() => startItem(plan, 'item1', ctx)).toThrow(/already done/)

    plan = startItem(plan, 'item2', ctx)
    plan = reopenItem(plan, 'item1')
    plan = finishItem(plan, 'item1', ctx)
    expect(runningItem(plan)!.id).toBe('item2')
    plan = reopenItem(plan, 'item1')
    expect(plan.items[0]!.doneAt).toBeNull()
  })

  it('never ends a session before it starts when the clock went backwards', () => {
    const { ctx, set } = clock()
    let plan = startItem(dayWith(ctx, 'a', 'b'), 'item1', ctx)
    set('08:50')
    expect(runningMinutes(plan, ctx.now())).toBe(0)
    plan = startItem(plan, 'item2', ctx)
    expect(plan.items[0]!.sessions).toEqual([{ start: at('2026-12-05', '09:00'), end: at('2026-12-05', '09:00') }])
    set('08:40')
    plan = stopRunning(plan, ctx)
    expect(plan.items[1]!.sessions[0]!.end).toBe(at('2026-12-05', '08:50'))
  })

  it('repairs stored sessions that end before they start', () => {
    const { ctx } = clock()
    const plan = dayWith(ctx, 'a')
    expect(repairSessions(plan)).toBe(plan)
    const bad = { ...plan, items: [{ ...plan.items[0]!, sessions: [{ start: at('2026-12-05', '10:00'), end: at('2026-12-05', '09:00') }] }] }
    expect(repairSessions(bad).items[0]!.sessions).toEqual([{ start: at('2026-12-05', '10:00'), end: at('2026-12-05', '10:00') }])
  })

  it('stops the timer of a todo that was done elsewhere', () => {
    const { ctx, set } = clock()
    let plan = startItem(dayWith(ctx, 'a'), 'item1', ctx)
    set('09:40')
    plan = reconcile(plan, () => ({ state: 'closed' }), ctx.now())
    expect(plan.items[0]!.doneAt).toBe(at('2026-12-05', '09:40'))
    expect(plan.items[0]!.sessions).toEqual([{ start: at('2026-12-05', '09:00'), end: at('2026-12-05', '09:40') }])
  })
})

describe('nextItem', () => {
  it('picks the earliest block that has not ended, then the first unplanned item', () => {
    const { ctx } = clock()
    let plan = dayWith(ctx, 'a', 'b', 'c', 'd')
    plan = planBlock(plan, 'item1', 9 * 60, 30) // 09:00–09:30
    plan = planBlock(plan, 'item2', 14 * 60, 30)
    plan = planBlock(plan, 'item3', 11 * 60, 30)
    expect(nextItem(plan, 9 * 60 + 10)!.id).toBe('item1')
    expect(nextItem(plan, 10 * 60)!.id).toBe('item3')
    plan = startItem(plan, 'item3', ctx)
    expect(nextItem(plan, 10 * 60)!.id).toBe('item2')
    plan = finishItem(plan, 'item2', ctx)
    expect(nextItem(plan, 10 * 60)!.id).toBe('item4')
    // Without unplanned items, the missed 09:00 block comes back.
    expect(nextItem(plan, 10 * 60, (i) => i.id !== 'item4')!.id).toBe('item1')
    plan = finishItem(plan, 'item1', ctx)
    expect(nextItem(plan, 10 * 60, (i) => i.id !== 'item4')).toBeUndefined()
  })

  it('falls back to missed blocks, earliest first, after upcoming and unplanned items', () => {
    const { ctx } = clock()
    let plan = dayWith(ctx, 'a', 'b', 'c', 'd')
    plan = planBlock(plan, 'item1', 9 * 60, 30) // 09:00–09:30, missed
    plan = planBlock(plan, 'item2', 8 * 60, 30) // 08:00–08:30, missed
    plan = planBlock(plan, 'item3', 13 * 60, 30) // still to come
    expect(nextItem(plan, 12 * 60)!.id).toBe('item3')
    plan = finishItem(plan, 'item3', ctx)
    expect(nextItem(plan, 12 * 60)!.id).toBe('item4')
    plan = finishItem(plan, 'item4', ctx)
    expect(nextItem(plan, 12 * 60)!.id).toBe('item2')
    plan = startItem(plan, 'item2', ctx)
    expect(nextItem(plan, 12 * 60)!.id).toBe('item1')
  })
})

describe('nextFreeSlot', () => {
  it('finds the first gap on the grid that fits, skipping done items', () => {
    const { ctx } = clock()
    let plan = dayWith(ctx, 'a', 'b', 'c')
    plan = planBlock(plan, 'item1', 9 * 60, 60) // 09:00–10:00
    plan = planBlock(plan, 'item2', 10 * 60 + 15, 30) // 10:15–10:45
    expect(nextFreeSlot(plan, 15, 9 * 60 + 5)).toBe(10 * 60)
    expect(nextFreeSlot(plan, 30, 9 * 60 + 5)).toBe(10 * 60 + 45)
    expect(nextFreeSlot(plan, 30, 8 * 60 + 10)).toBe(8 * 60 + 15)
    plan = finishItem(plan, 'item1', ctx)
    expect(nextFreeSlot(plan, 30, 9 * 60)).toBe(9 * 60)
    expect(nextFreeSlot(plan, 60, 23 * 60 + 10)).toBeNull()
  })
})

describe('carryOver', () => {
  it('carries what is open, unplanned, adding the tracked time', () => {
    const { ctx, set } = clock('2026-12-03')
    let prev: DayPlan = { ...createDay('2026-12-03'), items: [] }
    for (const n of ['a', 'b', 'c', 'd', 'e']) prev = addItem(prev, ref(n), n, ctx)
    prev = planBlock(prev, 'item1', 600, 30)
    prev = startItem(prev, 'item1', ctx)
    set('09:40', '2026-12-03')
    prev = stopRunning(prev, ctx)
    prev = finishItem(prev, 'item2', ctx) // done
    prev = { ...prev, items: prev.items.map((i) => (i.id === 'item3' ? { ...i, carry: false } : i)) } // unticked
    prev = { ...prev, items: prev.items.map((i) => (i.id === 'item5' ? { ...i, carriedFrom: '2026-11-30', priorMinutes: 25 } : i)) }

    const deleted = ref('d') // its note is gone, or lost its TODO label
    const next = carryOver(prev, '2026-12-05', (r) => r.noteId !== deleted.noteId, ctx)

    expect(next.date).toBe('2026-12-05')
    expect(next.wrappedAt).toBeNull()
    expect(next.items.map((i) => i.ref.noteId)).toEqual(['a', 'e'])
    expect(next.items[0]).toMatchObject({ block: null, sessions: [], doneAt: null, carriedFrom: '2026-12-03', priorMinutes: 40, carry: true })
    expect(next.items[1]).toMatchObject({ carriedFrom: '2026-11-30', priorMinutes: 25 })
    expect(new Set(next.items.map((i) => i.id)).size).toBe(2)
    expect(() => carryOver(prev, '2026-12-03', () => true, ctx)).toThrow()
  })

  it('counts a session left running up to the end of that day', () => {
    const { ctx } = clock('2026-12-04', '23:00')
    let prev = addItem(createDay('2026-12-04'), ref('a'), 'a', ctx)
    prev = startItem(prev, 'item1', ctx)
    expect(carryOver(prev, '2026-12-05', () => true, ctx).items[0]!.priorMinutes).toBe(60)
  })
})

describe('the end of the day', () => {
  it('sums estimate against actual: no estimate, over, under and carried time', () => {
    const { ctx, set } = clock()
    let p = dayWith(ctx, 'a', 'b', 'c', 'd', 'gone')
    p = planBlock(p, 'item1', 540, 20)
    p = planBlock(p, 'item2', 600, 30)
    p = startItem(p, 'item1', ctx) // a: 09:00–09:25, 25m against ~20m: over
    set('09:25')
    p = startItem(p, 'item2', ctx) // b: 09:25–09:35, 10m against ~30m: under
    set('09:35')
    p = finishItem(p, 'item2', ctx)
    p = startItem(p, 'item3', ctx) // c: no estimate, running since 09:35
    p = { ...p, items: p.items.map((i) => (i.id === 'item4' ? { ...i, priorMinutes: 50 } : i)) } // d: 50m earlier, ~45m
    p = startItem(p, 'item5', ctx) // gone: 09:35–09:40, its note deleted
    set('09:40')
    p = stopRunning(p, ctx)
    p = startItem(p, 'item3', ctx)
    set('09:45')

    const estimates: Record<string, number> = { a: 20, b: 30, d: 45 }
    const s = summary(p, ctx.now(), (r) => estimates[r.noteId], (i) => i.ref.noteId === 'gone')
    const row = (n: string) => s.items.find((x) => x.item.ref.noteId === n)!
    expect(row('a')).toMatchObject({ estimate: 20, today: 25, prior: 0, over: true })
    expect(row('b')).toMatchObject({ estimate: 30, today: 10, over: false })
    // A running session counts up to now; without an estimate it is never over.
    expect(row('c')).toMatchObject({ estimate: undefined, today: 5, over: false })
    // Earlier days' time counts toward the estimate, but stays apart from today's.
    expect(row('d')).toMatchObject({ estimate: 45, today: 0, prior: 50, over: true })
    expect(row('gone').today).toBe(5)
    expect(s).toMatchObject({
      total: 4, // the deleted note is left out of done/total, but its time counts
      done: 1,
      tracked: 25 + 10 + 5 + 5,
      prior: 50,
      planned: 50,
      estimated: 95,
      trackedAgainstEstimate: 25 + 10 + 50,
    })
  })

  it('sums an empty day to zero', () => {
    const s = summary(createDay('2026-12-05'), at('2026-12-05', '17:00'), () => undefined)
    expect(s).toMatchObject({ items: [], total: 0, done: 0, tracked: 0, prior: 0, planned: 0, estimated: 0 })
  })

  it('sets carry, and closing the day stops the timer once', () => {
    const { ctx, set } = clock()
    let p = dayWith(ctx, 'a', 'b')
    expect(setCarry(p, 'item1', true)).toBe(p)
    p = setCarry(p, 'item1', false)
    expect(p.items[0]!.carry).toBe(false)
    expect(() => setCarry(p, 'nope', true)).toThrow()

    p = startItem(p, 'item2', ctx)
    set('17:30')
    const wrapped = wrapDay(p, ctx)
    expect(runningItem(wrapped)).toBeUndefined()
    expect(wrapped.wrappedAt).toBe(at('2026-12-05', '17:30'))
    expect(wrapped.items[1]!.sessions[0]!.end).toBe(at('2026-12-05', '17:30'))
    set('18:00')
    expect(wrapDay(wrapped, ctx)).toBe(wrapped)
    expect(unwrapDay(wrapped).wrappedAt).toBeNull()
    // Unticked carry is respected the next day.
    expect(carryOver(wrapped, '2026-12-06', () => true, ctx).items.map((i) => i.ref.noteId)).toEqual(['b'])
  })
})

describe('midnight', () => {
  it('closes a session left running at the end of its day', () => {
    const { ctx } = clock('2026-12-04', '22:30')
    let plan = addItem(createDay('2026-12-04'), ref('a'), 'a', ctx)
    plan = startItem(plan, 'item1', ctx)
    plan = closeAtEndOfDay(plan)
    expect(plan.items[0]!.sessions[0]!.end).toBe(endOfDay('2026-12-04').toISOString())
    expect(closeAtEndOfDay(plan)).toBe(plan)
  })

  it('keeps a session another device started, never dropping it', () => {
    const { ctx, set } = clock()
    const base = dayWith(ctx, 'a', 'b')
    // The other device started b at 9:00; here a was started at 9:10, unsaved.
    const theirs = startItem(base, 'item2', ctx)
    set('09:10')
    const ours = startItem(base, 'item1', ctx)
    const merged = keepRunning(ours, theirs, ctx)
    expect(runningItem(merged)?.text).toBe('A')
    expect(merged.items[1]!.sessions).toEqual([{ start: at('2026-12-05', '09:00'), end: at('2026-12-05', '09:10') }])
    // Theirs is later: ours ends where it starts.
    set('09:20')
    const later = startItem(base, 'item2', ctx)
    const m2 = keepRunning(ours, later, ctx)
    expect(runningItem(m2)?.text).toBe('B')
    expect(m2.items[0]!.sessions).toEqual([{ start: at('2026-12-05', '09:10'), end: at('2026-12-05', '09:20') }])
    // An item we don't have is added; one we have already changes nothing.
    const fromOther = startItem(addItem(base, ref('c'), 'C', ctx), 'item3', ctx)
    expect(runningItem(keepRunning(base, fromOther, ctx))?.text).toBe('C')
    expect(keepRunning(theirs, theirs, ctx)).toBe(theirs)
    expect(keepRunning(base, base, ctx)).toBe(base)
  })

  it('splits a running session over two days and keeps the timer going', () => {
    const { ctx } = clock('2026-12-04', '23:30')
    let prev = addItem(createDay('2026-12-04'), ref('a'), 'a', ctx)
    prev = startItem(prev, 'item1', ctx)
    const carried = carryOver(prev, '2026-12-05', () => true, ctx)
    const split = splitAtMidnight(prev, carried, at('2026-12-05', '00:00'))
    expect(split.continued).toBe(true)
    expect(runningItem(split.prev)).toBeUndefined()
    expect(split.prev.items[0]!.sessions[0]!.end).toBe(endOfDay('2026-12-04').toISOString())
    const running = runningItem(split.next)!
    expect(running.ref).toEqual(ref('a'))
    expect(running.sessions).toEqual([{ start: startOfDay('2026-12-05').toISOString(), end: null }])
  })

  it('just stops the timer when the next day does not have the todo', () => {
    const { ctx } = clock('2026-12-04', '23:30')
    let prev = addItem(createDay('2026-12-04'), ref('a'), 'a', ctx)
    prev = startItem(prev, 'item1', ctx)
    const split = splitAtMidnight(prev, createDay('2026-12-05'), at('2026-12-05', '00:00'))
    expect(split.continued).toBe(false)
    expect(runningItem(split.prev)).toBeUndefined()
    expect(split.next.items).toEqual([])
  })

  it('stops at midnight without going on when the new day is noticed late (the device slept)', () => {
    const { ctx } = clock('2026-12-04', '23:30')
    let prev = addItem(createDay('2026-12-04'), ref('a'), 'a', ctx)
    prev = startItem(prev, 'item1', ctx)
    const carried = carryOver(prev, '2026-12-05', () => true, ctx)
    // Within the grace period the timer goes on...
    expect(splitAtMidnight(prev, carried, at('2026-12-05', '00:01')).continued).toBe(true)
    // ...but a tick at 07:12 means the laptop slept: the night isn't counted.
    const split = splitAtMidnight(prev, carried, at('2026-12-05', '07:12'))
    expect(split.continued).toBe(false)
    expect(split.prev.items[0]!.sessions[0]!.end).toBe(endOfDay('2026-12-04').toISOString())
    expect(runningItem(split.next)).toBeUndefined()
    expect(split.next).toBe(carried)
  })
})

describe('formatting', () => {
  it('writes durations, clock times and timers', () => {
    expect([0, 5, 60, 90, 125].map(formatDuration)).toEqual(['0m', '5m', '1h', '1h30m', '2h05m'])
    expect(formatClock(7 * 60)).toBe('07:00')
    expect(formatClock(24 * 60)).toBe('24:00')
    expect(formatSpan(11 * 60, 20)).toBe('11:00–11:20')
    expect(formatElapsed(245_000)).toBe('4:05')
    expect(formatElapsed(3_725_000)).toBe('1:02:05')
  })
})
