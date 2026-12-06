import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, shallowRef } from 'vue'
import {
  actualMinutes,
  addItem,
  createDay,
  planBlock,
  resizeBlock,
  runningItem,
  startItem,
  type Context,
  type DayPlan,
  type TodoRef,
} from '../../domain'
import { CHECK_MS, createReminders, reminderMessage, type Notifier, type ReminderDay } from './useReminders'

const DATE = '2026-12-05'
const at = (time: string) => {
  const [h, m] = time.split(':').map(Number)
  return new Date(2026, 11, 5, h!, m!)
}
const ref = (noteId: string): TodoRef => ({ boardId: 'b1', noteId })

/** A day store stand-in: items `a` (10:00–10:20) and `b` (10:30–11:00), with `a` started at 10:00. */
function fakeDay() {
  let n = 0
  const ctx: Context = { newId: () => `item${++n}`, now: () => new Date(Date.now()).toISOString() }
  vi.setSystemTime(at('10:00'))
  let p: DayPlan = createDay(DATE)
  p = addItem(p, ref('a'), 'Review PR', ctx)
  p = addItem(p, ref('b'), 'Write docs', ctx)
  p = planBlock(p, 'item1', 10 * 60, 20)
  p = planBlock(p, 'item2', 10 * 60 + 30, 30)
  p = startItem(p, 'item1', ctx)
  const plan = shallowRef<DayPlan | null>(p)
  const day: ReminderDay & { ctx: Context; plan: typeof plan } = {
    ctx,
    plan,
    running: computed(() => (plan.value ? runningItem(plan.value) : undefined)),
    estimateOf: (r) => (r.noteId === 'a' ? 20 : undefined),
    trackedMinutes: (item, now) => actualMinutes(item, now.toISOString()) + item.priorMinutes,
    extend: vi.fn((id: string, minutes: number) => {
      const b = plan.value!.items.find((i) => i.id === id)!.block!
      plan.value = resizeBlock(plan.value!, id, b.minutes + minutes)
    }),
    finish: vi.fn(async () => null),
    startNext: vi.fn(async () => null),
  }
  return day
}

function fakeNotifier(over: Partial<Notifier> = {}): Notifier & { shown: string[] } {
  const shown: string[] = []
  return {
    shown,
    supported: () => true,
    permission: () => 'granted',
    request: async () => 'granted',
    hidden: () => true,
    show: (title, body) => void shown.push(`${title}: ${body}`),
    ...over,
  }
}

const memoryStorage = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
}

describe('the block-end reminder', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fires once when the running block’s end passes', () => {
    const day = fakeDay()
    const r = createReminders(day, { notifier: fakeNotifier() })
    r.start()
    vi.advanceTimersByTime(19 * 60_000)
    expect(r.reminder.value).toBeNull()
    vi.advanceTimersByTime(60_000 + CHECK_MS)
    expect(r.reminder.value?.message).toBe('‘Review PR’ block ended · 20m of ~20m')
    r.dismiss()
    vi.advanceTimersByTime(10 * 60_000)
    expect(r.reminder.value).toBeNull()
    r.stop()
  })

  it('does not fire after a reload past the end', () => {
    const day = fakeDay()
    vi.setSystemTime(at('10:25'))
    const r = createReminders(day, { notifier: fakeNotifier() })
    r.start()
    vi.advanceTimersByTime(5 * 60_000)
    expect(r.reminder.value).toBeNull()
  })

  it('does not fire for a block whose todo isn’t running', () => {
    const day = fakeDay()
    day.plan.value = startItem(day.plan.value!, 'item2', day.ctx) // b runs; a's block ends at 10:20
    const r = createReminders(day, { notifier: fakeNotifier() })
    r.start()
    vi.advanceTimersByTime(25 * 60_000)
    expect(r.reminder.value).toBeNull()
    vi.advanceTimersByTime(36 * 60_000) // b's block ends at 11:00
    expect(r.reminder.value?.text).toBe('Write docs')
  })

  it('fires again at the new end after +15m', () => {
    const day = fakeDay()
    const r = createReminders(day, { notifier: fakeNotifier() })
    r.start()
    vi.advanceTimersByTime(21 * 60_000)
    expect(r.reminder.value).not.toBeNull()
    r.extend()
    expect(day.extend).toHaveBeenCalledWith('item1', 15)
    expect(r.reminder.value).toBeNull()
    vi.advanceTimersByTime(10 * 60_000)
    expect(r.reminder.value).toBeNull()
    vi.advanceTimersByTime(5 * 60_000)
    expect(r.reminder.value?.message).toBe('‘Review PR’ block ended · 35m of ~20m')
  })

  it('Done finishes the todo and Next starts the next one', async () => {
    const day = fakeDay()
    const r = createReminders(day, { notifier: fakeNotifier() })
    r.start()
    vi.advanceTimersByTime(21 * 60_000)
    await r.done()
    expect(day.finish).toHaveBeenCalledWith(ref('a'))
    expect(r.reminder.value).toBeNull()

    const day2 = fakeDay()
    const r2 = createReminders(day2, { notifier: fakeNotifier() })
    r2.start()
    vi.advanceTimersByTime(21 * 60_000)
    await r2.next()
    expect(day2.startNext).toHaveBeenCalled()
  })

  it('goes away when another todo is started', () => {
    const day = fakeDay()
    const r = createReminders(day, { notifier: fakeNotifier() })
    r.start()
    vi.advanceTimersByTime(21 * 60_000)
    expect(r.reminder.value).not.toBeNull()
    day.plan.value = startItem(day.plan.value!, 'item2', day.ctx)
    vi.advanceTimersByTime(CHECK_MS)
    expect(r.reminder.value).toBeNull()
  })

  describe('OS notifications', () => {
    it('shows one when turned on, permitted and the tab is hidden', async () => {
      const day = fakeDay()
      const notifier = fakeNotifier({ permission: () => 'default', request: async () => 'granted' })
      const storage = memoryStorage()
      const r = createReminders(day, { notifier, storage })
      expect(r.notifySupported).toBe(true)
      expect(await r.setNotify(true)).toBeNull()
      expect(storage.getItem('chevron-notes.notify')).toBe('on')
      notifier.permission = () => 'granted'
      r.start()
      vi.advanceTimersByTime(21 * 60_000)
      expect(notifier.shown).toEqual(['Block ended: ‘Review PR’ block ended · 20m of ~20m'])
      expect(r.reminder.value).not.toBeNull() // the in-app notice too
    })

    it('shows none while the tab is in sight, or when turned off', () => {
      const day = fakeDay()
      const visible = fakeNotifier({ hidden: () => false })
      const r = createReminders(day, { notifier: visible, storage: memoryStorage({ 'chevron-notes.notify': 'on' }) })
      expect(r.notifyOn.value).toBe(true)
      r.start()
      vi.advanceTimersByTime(21 * 60_000)
      expect(visible.shown).toEqual([])

      const off = fakeNotifier()
      const r2 = createReminders(fakeDay(), { notifier: off, storage: memoryStorage() })
      r2.start()
      vi.advanceTimersByTime(21 * 60_000)
      expect(off.shown).toEqual([])
      expect(r2.reminder.value).not.toBeNull()
    })

    it('is not offered without a secure context (the iPad over LAN HTTP)', async () => {
      const r = createReminders(fakeDay(), { notifier: fakeNotifier({ supported: () => false }), storage: memoryStorage({ 'chevron-notes.notify': 'on' }) })
      expect(r.notifySupported).toBe(false)
      expect(r.notifyOn.value).toBe(false)
      expect(await r.setNotify(true)).toMatch(/can’t show notifications/)
    })

    it('says so when permission is refused', async () => {
      const r = createReminders(fakeDay(), {
        notifier: fakeNotifier({ permission: () => 'default', request: async () => 'denied' }),
        storage: memoryStorage(),
      })
      expect(await r.setNotify(true)).toMatch(/blocked/)
      expect(r.notifyOn.value).toBe(false)
    })
  })

  it('writes the estimate only when there is one', () => {
    expect(reminderMessage('Call', 25, undefined)).toBe('‘Call’ block ended · 25m')
  })
})
