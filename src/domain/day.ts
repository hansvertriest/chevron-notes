import { DomainError, type Context } from './board'
import type { BoardId, NoteId } from './types'

/**
 * The plan of one day: which todos it holds, when they are planned, the time
 * tracked on them and when they were finished. A todo is always a note with
 * the `todo` label on some board; the day only points to it.
 *
 * Every command is pure, like those in `board.ts`: it takes a plan and returns
 * a new one. Times of day are minutes after the start of the day, local time.
 */

/** `YYYY-MM-DD`, in the device's local time. */
export type LocalDate = string

export const DAY_SCHEMA_VERSION = 1

/** The board that holds todos typed without a board of their own. */
export const TODOS_BOARD_ID: BoardId = 'todos'
export const TODOS_BOARD_NAME = 'Todos'

/** Where a day starts, in minutes after local midnight. */
export const DAY_START_MINUTES = 0
export const DAY_MINUTES = 24 * 60
/** Dragging and resizing in the timeline snap blocks to this grid. */
export const SNAP_MINUTES = 15
export const MIN_BLOCK_MINUTES = 15
/** The length of a block for a todo without an estimate. */
export const DEFAULT_BLOCK_MINUTES = 30

export interface TodoRef {
  boardId: BoardId
  noteId: NoteId
}

/** Tracked time; `end` is null while the timer runs. Both ISO timestamps. */
export interface Session {
  start: string
  end: string | null
}

/** A planned slot: `start` minutes into the day, lasting `minutes`. */
export interface Block {
  start: number
  minutes: number
}

export interface PlanItem {
  id: string
  ref: TodoRef
  /** The note's text when it was last seen, shown when the note is gone. */
  text: string
  /** Null while it is on today's list but not planned. */
  block: Block | null
  sessions: Session[]
  doneAt: string | null
  /** The first day it was on, when it was carried from an earlier day. */
  carriedFrom: LocalDate | null
  /** Time tracked on it on earlier days. */
  priorMinutes: number
  /** Whether it moves to the next day when it isn't done. */
  carry: boolean
}

export interface DayPlan {
  schemaVersion: typeof DAY_SCHEMA_VERSION
  date: LocalDate
  /** Unused in the PoC, as on boards. */
  ownerId: null
  items: PlanItem[]
  wrappedAt: string | null
}

/* ---------- dates ---------- */

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar date written as `YYYY-MM-DD`. */
export function isLocalDate(s: string): boolean {
  const m = DATE.exec(s)
  if (!m) return false
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3])
}

/** The day an instant falls on, taking `DAY_START_MINUTES` into account. */
export function localDate(at: Date): LocalDate {
  const d = new Date(at.getTime() - DAY_START_MINUTES * 60_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Minutes since the start of the day `at` falls on. */
export function minuteOfDay(at: Date): number {
  const m = at.getHours() * 60 + at.getMinutes() + at.getSeconds() / 60 - DAY_START_MINUTES
  return m < 0 ? m + DAY_MINUTES : m
}

/** The first instant of a day. */
export function startOfDay(date: LocalDate): Date {
  const m = DATE.exec(date)
  if (!m) throw new DomainError(`Not a date: ${date}`)
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, DAY_START_MINUTES)
}

/** The last instant of a day (23:59:59.999 with the default day start). */
export function endOfDay(date: LocalDate): Date {
  const next = startOfDay(date)
  next.setDate(next.getDate() + 1)
  return new Date(next.getTime() - 1)
}

/* ---------- queries ---------- */

export const sameRef = (a: TodoRef, b: TodoRef) => a.boardId === b.boardId && a.noteId === b.noteId

export function itemById(plan: DayPlan, id: string): PlanItem | undefined {
  return plan.items.find((i) => i.id === id)
}

export function itemByRef(plan: DayPlan, ref: TodoRef): PlanItem | undefined {
  return plan.items.find((i) => sameRef(i.ref, ref))
}

/** The item whose timer runs, if any. There is at most one. */
export function runningItem(plan: DayPlan): PlanItem | undefined {
  return plan.items.find((i) => i.sessions.some((s) => s.end === null))
}

/** Whole minutes tracked on the item today; a running session counts up to `now`. */
export function actualMinutes(item: PlanItem, now: string): number {
  const nowMs = Date.parse(now)
  const ms = item.sessions.reduce((sum, s) => sum + Math.max(0, (s.end ? Date.parse(s.end) : nowMs) - Date.parse(s.start)), 0)
  return Math.round(ms / 60_000)
}

/** Today's items without a block: carried ones first, then in the order they were added. */
export function unplannedItems(plan: DayPlan): PlanItem[] {
  const open = plan.items.filter((i) => !i.block)
  return [...open.filter((i) => i.carriedFrom), ...open.filter((i) => !i.carriedFrom)]
}

/**
 * What to work on next, among open, not running items: the one with the
 * earliest block that hasn't ended at `nowMinute`, or else the first
 * unplanned one, or else the one whose block ended longest ago without it
 * being done (a missed block doesn't drop out of `/next`).
 * `available` can skip items, such as those whose note is gone.
 */
export function nextItem(
  plan: DayPlan,
  nowMinute: number,
  available: (item: PlanItem) => boolean = () => true,
): PlanItem | undefined {
  const running = runningItem(plan)
  const candidates = plan.items.filter((i) => !i.doneAt && i !== running && available(i))
  const byStart = (a: PlanItem, b: PlanItem) => a.block!.start - b.block!.start
  const ended = (i: PlanItem) => i.block!.start + i.block!.minutes <= nowMinute
  const planned = candidates.filter((i) => i.block)
  return (
    planned.filter((i) => !ended(i)).sort(byStart)[0] ??
    unplannedItems(plan).find((i) => candidates.includes(i)) ??
    planned.filter(ended).sort(byStart)[0]
  )
}

/**
 * The earliest start on the grid, from `fromMinute` on, where a block of
 * `minutes` fits without overlapping the block of an open item. Null when the
 * rest of the day has no such gap.
 */
export function nextFreeSlot(plan: DayPlan, minutes: number, fromMinute: number): number | null {
  const length = blockLength(minutes)
  const busy = plan.items.filter((i) => i.block && !i.doneAt).map((i) => i.block!)
  for (let start = Math.max(0, Math.ceil(fromMinute / SNAP_MINUTES) * SNAP_MINUTES); start + length <= DAY_MINUTES; start += SNAP_MINUTES) {
    const clash = busy.find((b) => start < b.start + b.minutes && b.start < start + length)
    if (!clash) return start
    // Jump past the clash, back onto the grid.
    start = Math.ceil((clash.start + clash.minutes) / SNAP_MINUTES) * SNAP_MINUTES - SNAP_MINUTES
  }
  return null
}

/* ---------- commands ---------- */

export function createDay(date: LocalDate): DayPlan {
  if (!isLocalDate(date)) throw new DomainError(`Not a date: ${date}`)
  return { schemaVersion: DAY_SCHEMA_VERSION, date, ownerId: null, items: [], wrappedAt: null }
}

function newItem(ref: TodoRef, text: string, ctx: Context): PlanItem {
  return {
    id: ctx.newId(),
    ref: { boardId: ref.boardId, noteId: ref.noteId },
    text,
    block: null,
    sessions: [],
    doneAt: null,
    carriedFrom: null,
    priorMinutes: 0,
    carry: true,
  }
}

/** Puts a todo on the day, unplanned. A day holds each todo once, so adding it again changes nothing. */
export function addItem(plan: DayPlan, ref: TodoRef, text: string, ctx: Context): DayPlan {
  if (itemByRef(plan, ref)) return plan
  return { ...plan, items: [...plan.items, newItem(ref, text, ctx)] }
}

/** Follows todos whose notes moved to another board: `moved` maps each old note id to the new one. */
export function moveRefs(plan: DayPlan, from: BoardId, to: BoardId, moved: ReadonlyMap<NoteId, NoteId>): DayPlan {
  const follows = (i: PlanItem) => i.ref.boardId === from && moved.has(i.ref.noteId)
  if (!plan.items.some(follows)) return plan
  return {
    ...plan,
    items: plan.items.map((i) => (follows(i) ? { ...i, ref: { boardId: to, noteId: moved.get(i.ref.noteId)! } } : i)),
  }
}

/** Keeps the text snapshot in step with the note. */
export function refreshText(plan: DayPlan, ref: TodoRef, text: string): DayPlan {
  const item = itemByRef(plan, ref)
  if (!item || item.text === text) return plan
  return mapItem(plan, item.id, (i) => ({ ...i, text }))
}

function mapItem(plan: DayPlan, id: string, f: (item: PlanItem) => PlanItem): DayPlan {
  if (!itemById(plan, id)) throw new DomainError('That todo is not on this day.')
  return { ...plan, items: plan.items.map((i) => (i.id === id ? f(i) : i)) }
}

/**
 * A block is never shorter than the time it was given: whole minutes, rounded
 * up, at least 15 and at most the whole day. A `~20m` estimate gives a
 * 20-minute block and a `~50m` one a 50-minute block.
 */
const blockLength = (m: number) => Math.min(DAY_MINUTES, Math.max(MIN_BLOCK_MINUTES, Math.ceil(m)))

/**
 * A block at least the minimum length and inside the day. The start is kept
 * as given (a typed `@11:10` stays 11:10): snapping to the 15-minute grid
 * belongs to dragging and resizing, which do it in `ui/day/dragPlan.ts`.
 */
export function fitBlock(start: number, minutes: number): Block {
  const length = blockLength(minutes)
  return { start: Math.min(Math.max(0, start), DAY_MINUTES - length), minutes: length }
}

export function planBlock(plan: DayPlan, id: string, start: number, minutes: number): DayPlan {
  return mapItem(plan, id, (i) => ({ ...i, block: fitBlock(start, minutes) }))
}

/** Moves a planned block, keeping its length. */
export function moveBlock(plan: DayPlan, id: string, start: number): DayPlan {
  return mapItem(plan, id, (i) => {
    if (!i.block) throw new DomainError('That todo is not planned yet.')
    return { ...i, block: fitBlock(start, i.block.minutes) }
  })
}

/** Changes a planned block's length, keeping its start where it fits. */
export function resizeBlock(plan: DayPlan, id: string, minutes: number): DayPlan {
  return mapItem(plan, id, (i) => {
    if (!i.block) throw new DomainError('That todo is not planned yet.')
    return { ...i, block: fitBlock(i.block.start, minutes) }
  })
}

/** Takes the block away; the todo stays on the day, unplanned. */
export function unplan(plan: DayPlan, id: string): DayPlan {
  return mapItem(plan, id, (i) => ({ ...i, block: null }))
}

export function removeItem(plan: DayPlan, id: string): DayPlan {
  return { ...plan, items: plan.items.filter((i) => i.id !== id) }
}

/**
 * The end of a session closed at `at`: never before its start, so a clock
 * that went backwards gives an empty session rather than a negative one.
 */
function closedAt(start: string, at: string): string {
  return Date.parse(at) < Date.parse(start) ? start : at
}

/** Closes the running session, if any, at `at`. */
function closeRunning(plan: DayPlan, at: string): DayPlan {
  const running = runningItem(plan)
  if (!running) return plan
  return mapItem(plan, running.id, (i) => ({
    ...i,
    sessions: i.sessions.map((s) => (s.end === null ? { ...s, end: closedAt(s.start, at) } : s)),
  }))
}

/**
 * Sessions that end before they start (written while the clock went
 * backwards) end at their start instead. Returns the same plan when there are none.
 */
export function repairSessions(plan: DayPlan): DayPlan {
  const bad = (s: Session) => s.end !== null && Date.parse(s.end) < Date.parse(s.start)
  if (!plan.items.some((i) => i.sessions.some(bad))) return plan
  return {
    ...plan,
    items: plan.items.map((i) =>
      i.sessions.some(bad) ? { ...i, sessions: i.sessions.map((s) => (bad(s) ? { ...s, end: s.start } : s)) } : i,
    ),
  }
}

/** Minutes the running session has lasted at `now`; 0 when nothing runs. */
export function runningMinutes(plan: DayPlan, now: string): number {
  const s = runningItem(plan)?.sessions.find((x) => x.end === null)
  return s ? Math.max(0, (Date.parse(now) - Date.parse(s.start)) / 60_000) : 0
}

/** Starts the timer on an item, stopping whatever ran before at the same instant. */
export function startItem(plan: DayPlan, id: string, ctx: Context): DayPlan {
  const item = itemById(plan, id)
  if (!item) throw new DomainError('That todo is not on this day.')
  if (item.doneAt) throw new DomainError('That todo is already done.')
  if (runningItem(plan) === item) return plan
  const now = ctx.now()
  return mapItem(closeRunning(plan, now), id, (i) => ({ ...i, sessions: [...i.sessions, { start: now, end: null }] }))
}

export function stopRunning(plan: DayPlan, ctx: Context): DayPlan {
  return closeRunning(plan, ctx.now())
}

/**
 * `fetched`, the plan as stored, has a session running that `plan` lacks:
 * another device started it while `plan` had changes of its own. It is added
 * to `plan` (with its item, when `plan` doesn't have it) so it is never lost.
 * Of two running sessions the later goes on and the earlier ends where the
 * later starts. A todo done here gets it closed at once.
 */
export function keepRunning(plan: DayPlan, fetched: DayPlan, ctx: Context): DayPlan {
  const theirs = runningItem(fetched)
  const session = theirs?.sessions.find((s) => s.end === null)
  if (!theirs || !session) return plan
  const mine = itemByRef(plan, theirs.ref)
  if (mine?.sessions.some((s) => s.start === session.start)) return plan
  const ourStart = runningItem(plan)?.sessions.find((s) => s.end === null)?.start
  const added = addItem(plan, theirs.ref, theirs.text, ctx)
  const id = itemByRef(added, theirs.ref)!.id
  const endAt = mine?.doneAt ?? (ourStart && Date.parse(ourStart) >= Date.parse(session.start) ? ourStart : null)
  if (endAt) {
    return mapItem(added, id, (i) => ({ ...i, sessions: [...i.sessions, { start: session.start, end: closedAt(session.start, endAt) }] }))
  }
  return mapItem(closeRunning(added, session.start), id, (i) => ({ ...i, sessions: [...i.sessions, { start: session.start, end: null }] }))
}

/** Marks an item done, stopping its timer if it runs. */
export function finishItem(plan: DayPlan, id: string, ctx: Context): DayPlan {
  const item = itemById(plan, id)
  if (!item) throw new DomainError('That todo is not on this day.')
  if (item.doneAt) return plan
  const now = ctx.now()
  const stopped = runningItem(plan) === item ? closeRunning(plan, now) : plan
  return mapItem(stopped, id, (i) => ({ ...i, doneAt: now }))
}

export function reopenItem(plan: DayPlan, id: string): DayPlan {
  return mapItem(plan, id, (i) => ({ ...i, doneAt: null }))
}

/** What is known about a todo's note: it still has the label, it lost it, or it is gone. */
export type NoteState = 'open' | 'closed' | 'deleted'

/**
 * Brings the day in step with the notes: an item whose note lost its TODO
 * label is done (keeping when it was first seen done), one whose label is
 * back is open again, and the text snapshot follows the note. Items `seen`
 * knows nothing about, and deleted notes, are left alone. Returns the same
 * plan when nothing changed.
 */
export function reconcile(
  plan: DayPlan,
  seen: (ref: TodoRef) => { state: NoteState; text?: string } | undefined,
  now: string,
): DayPlan {
  let changed = false
  const items = plan.items.map((i) => {
    const s = seen(i.ref)
    if (!s || s.state === 'deleted') return i
    const text = s.text ?? i.text
    const doneAt = s.state === 'closed' ? (i.doneAt ?? now) : null
    if (text === i.text && doneAt === i.doneAt) return i
    changed = true
    // Done elsewhere while its timer ran: the timer stops.
    const sessions = doneAt && !i.doneAt ? i.sessions.map((x) => (x.end === null ? { ...x, end: closedAt(x.start, now) } : x)) : i.sessions
    return { ...i, text, doneAt, sessions }
  })
  return changed ? { ...plan, items } : plan
}

/* ---------- across days ---------- */

/**
 * Closes a session still running at the end of the plan's day, at its last
 * instant. Used when a day is left behind with the timer on.
 */
export function closeAtEndOfDay(plan: DayPlan): DayPlan {
  return closeRunning(plan, endOfDay(plan.date).toISOString())
}

/**
 * Starts a new day from the most recent earlier one. An item moves along when
 * it isn't done, its `carry` is on and `stillOpen` says its note still exists
 * with the TODO label. It arrives unplanned, keeps the day it was first
 * carried from, and adds that day's tracked time to `priorMinutes`.
 *
 * This is the one place where a day gets its items when it is created, and so
 * the hook for recurring todos later.
 */
export function carryOver(
  prev: DayPlan,
  date: LocalDate,
  stillOpen: (ref: TodoRef) => boolean,
  ctx: Context,
): DayPlan {
  if (!(date > prev.date)) throw new DomainError('A day can only carry over to a later day.')
  const end = endOfDay(prev.date).toISOString()
  const items = prev.items
    .filter((i) => !i.doneAt && i.carry && stillOpen(i.ref))
    .map((i): PlanItem => ({
      ...newItem(i.ref, i.text, ctx),
      carriedFrom: i.carriedFrom ?? prev.date,
      priorMinutes: i.priorMinutes + actualMinutes(i, end),
    }))
  return { ...createDay(date), items }
}

/**
 * How late after midnight the new day may be noticed for the timer to go on
 * across it. Later than that the device most likely slept, and the time since
 * midnight wasn't work.
 */
export const MIDNIGHT_GRACE_MS = 2 * 60_000

/**
 * The timer ran past midnight with the app open: the session is closed at the
 * end of `prev`, and a new one starts at the start of `next` on the same todo
 * when `next` has it (as carried). It just stops instead when `next` doesn't
 * have it, or when `now` (the moment the new day was noticed) is more than
 * `MIDNIGHT_GRACE_MS` after `next` began. `continued` says which happened.
 */
export function splitAtMidnight(
  prev: DayPlan,
  next: DayPlan,
  now: string,
): { prev: DayPlan; next: DayPlan; continued: boolean } {
  const running = runningItem(prev)
  if (!running) return { prev, next, continued: false }
  const closed = closeAtEndOfDay(prev)
  const carried = itemByRef(next, running.ref)
  const late = Date.parse(now) - startOfDay(next.date).getTime() > MIDNIGHT_GRACE_MS
  if (!carried || carried.doneAt || late) return { prev: closed, next, continued: false }
  const start = startOfDay(next.date).toISOString()
  const stopped = closeRunning(next, start)
  return {
    prev: closed,
    next: mapItem(stopped, carried.id, (i) => ({ ...i, sessions: [...i.sessions, { start, end: null }] })),
    continued: true,
  }
}

/* ---------- the end of the day ---------- */

/** Whether an unfinished item moves to the next day. */
export function setCarry(plan: DayPlan, id: string, carry: boolean): DayPlan {
  const item = itemById(plan, id)
  if (!item) throw new DomainError('That todo is not on this day.')
  if (item.carry === carry) return plan
  return mapItem(plan, id, (i) => ({ ...i, carry }))
}

/** Closes the day: the timer stops and `wrappedAt` records when. Closing it again changes nothing. */
export function wrapDay(plan: DayPlan, ctx: Context): DayPlan {
  if (plan.wrappedAt) return plan
  const now = ctx.now()
  return { ...closeRunning(plan, now), wrappedAt: now }
}

/** Opens a closed day again, to go on working on it. */
export function unwrapDay(plan: DayPlan): DayPlan {
  return plan.wrappedAt ? { ...plan, wrappedAt: null } : plan
}

/** One item in the end-of-day review. */
export interface ItemSummary {
  item: PlanItem
  /** The note's estimate, when it has one. */
  estimate: number | undefined
  /** Whole minutes tracked on this day. */
  today: number
  /** Minutes tracked on earlier days, before it was carried here. */
  prior: number
  /** `today + prior` is more than the estimate. */
  over: boolean
}

export interface DaySummary {
  items: ItemSummary[]
  /** Items counted for "done of total"; todos whose note is gone are left out. */
  total: number
  done: number
  /** Minutes tracked on this day, on every item. */
  tracked: number
  /** Minutes tracked on earlier days on the items carried here. */
  prior: number
  /** The length of every block planned on this day. */
  planned: number
  /** The estimates of the items that have one. */
  estimated: number
  /** Tracked minutes (this day and before) on the items that have an estimate: what `estimated` compares to. */
  trackedAgainstEstimate: number
}

/**
 * What the review shows: per item, its estimate against the time tracked on
 * it (this day's and earlier days' apart), and the totals for the day.
 * `estimateOf` reads the note's estimate; `gone` says a todo's note is deleted.
 */
export function summary(
  plan: DayPlan,
  now: string,
  estimateOf: (ref: TodoRef) => number | undefined,
  gone: (item: PlanItem) => boolean = () => false,
): DaySummary {
  const items = plan.items.map((item): ItemSummary => {
    const estimate = estimateOf(item.ref)
    const today = actualMinutes(item, now)
    const prior = item.priorMinutes
    return { item, estimate, today, prior, over: estimate !== undefined && today + prior > estimate }
  })
  const counted = items.filter((s) => !gone(s.item))
  const sum = (xs: ItemSummary[], f: (s: ItemSummary) => number) => xs.reduce((n, s) => n + f(s), 0)
  const estimated = items.filter((s) => s.estimate !== undefined)
  return {
    items,
    total: counted.length,
    done: counted.filter((s) => s.item.doneAt).length,
    tracked: sum(items, (s) => s.today),
    prior: sum(items, (s) => s.prior),
    planned: sum(items, (s) => s.item.block?.minutes ?? 0),
    estimated: sum(estimated, (s) => s.estimate!),
    trackedAgainstEstimate: sum(estimated, (s) => s.today + s.prior),
  }
}
