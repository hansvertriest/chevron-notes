import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, type InjectionKey, type Ref } from 'vue'
import { formatDuration, startOfDay, type DayPlan, type PlanItem, type TodoRef } from '../../domain'

/**
 * The block-end reminder. Every 15 s it checks whether the running todo's
 * block ended between the last check and now. It only fires on that
 * crossing, so a reload after the end never repeats an old reminder, and a
 * block extended with +15m fires again when its new end passes.
 *
 * The reminder is an in-app notice that stays until it is handled. When the
 * browser allows it (a secure context: HTTPS or localhost), the user has
 * turned on "Notify me" and the tab is hidden, it is also an OS notification.
 * On the iPad over LAN HTTP there is no secure context, so only the notice.
 */

export const CHECK_MS = 15_000
export const EXTEND_MINUTES = 15
const STORAGE_KEY = 'chevron-notes.notify'

/** What the reminder needs from the day store. */
export interface ReminderDay {
  plan: Readonly<Ref<DayPlan | null>>
  running: Readonly<Ref<PlanItem | null | undefined>>
  estimateOf(ref: TodoRef): number | undefined
  trackedMinutes(item: PlanItem, now: Date): number
  extend(itemId: string, minutes: number): void
  finish(ref: TodoRef): Promise<string | null>
  startNext(): Promise<string | null>
}

/** The browser's Notification API, or a stand-in for tests. */
export interface Notifier {
  /** The API exists and the page is a secure context. */
  supported(): boolean
  permission(): NotificationPermission
  request(): Promise<NotificationPermission>
  /** Whether the page is out of sight, the only time an OS notification is shown. */
  hidden(): boolean
  show(title: string, body: string, onClick: () => void): void
}

export interface Reminder {
  itemId: string
  ref: TodoRef
  text: string
  /** `'Review PR' block ended · 25m of ~20m` */
  message: string
}

export const browserNotifier: Notifier = {
  supported: () => typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext,
  permission: () => Notification.permission,
  request: () => Notification.requestPermission(),
  hidden: () => document.visibilityState === 'hidden',
  show(title, body, onClick) {
    const n = new Notification(title, { body, tag: 'chevron-notes-block-end' })
    n.onclick = () => {
      window.focus()
      onClick()
      n.close()
    }
  },
}

/** `localStorage`, when there is one. */
const memory = new Map<string, string>()
const defaultStorage: Pick<Storage, 'getItem' | 'setItem'> =
  typeof localStorage !== 'undefined'
    ? localStorage
    : { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v) }

export function reminderMessage(text: string, tracked: number, estimate: number | undefined): string {
  const of = estimate !== undefined ? ` of ~${formatDuration(estimate)}` : ''
  return `‘${text}’ block ended · ${formatDuration(tracked)}${of}`
}

/** When the item's block ends, as epoch ms, or null when it has no block. */
export function blockEnd(plan: DayPlan, item: PlanItem): number | null {
  if (!item.block) return null
  return startOfDay(plan.date).getTime() + (item.block.start + item.block.minutes) * 60_000
}

export function createReminders(
  day: ReminderDay,
  opts: { now?: () => number; notifier?: Notifier; storage?: Pick<Storage, 'getItem' | 'setItem'> } = {},
) {
  const now = opts.now ?? Date.now
  const notifier = opts.notifier ?? browserNotifier
  const storage = opts.storage ?? defaultStorage

  const reminder = shallowRef<Reminder | null>(null)
  const supported = notifier.supported()
  const notifyOn = ref(supported && storage.getItem(STORAGE_KEY) === 'on' && notifier.permission() === 'granted')

  let last = now()
  let timer: ReturnType<typeof setInterval> | null = null

  /** Fires when the running block's end lies in (last check, now]. */
  function check() {
    const t = now()
    const since = last
    last = t
    const plan = day.plan.value
    const item = day.running.value
    // A notice about a todo that is no longer running has been handled elsewhere.
    if (reminder.value && reminder.value.itemId !== item?.id) reminder.value = null
    if (!plan || !item) return
    const end = blockEnd(plan, item)
    if (end === null || end <= since || end > t) return
    const message = reminderMessage(item.text, day.trackedMinutes(item, new Date(t)), day.estimateOf(item.ref))
    reminder.value = { itemId: item.id, ref: item.ref, text: item.text, message }
    if (notifyOn.value && notifier.permission() === 'granted' && notifier.hidden()) {
      try {
        notifier.show('Block ended', message, () => {})
      } catch {
        // Some browsers only allow notifications from a service worker: the notice is enough.
      }
    }
  }

  function start() {
    if (timer) return
    last = now()
    timer = setInterval(check, CHECK_MS)
  }
  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  /** Takes the reminder being handled off the screen. */
  const current = () => {
    const r = reminder.value
    reminder.value = null
    return r
  }

  return {
    reminder: computed(() => reminder.value),
    /** The browser can show OS notifications here: the "Notify me" toggle is shown. */
    notifySupported: supported,
    notifyOn: computed(() => notifyOn.value),
    check,
    start,
    stop,
    /** +15m: the block gets longer, and the reminder fires again at its new end. */
    extend() {
      const r = current()
      if (r) day.extend(r.itemId, EXTEND_MINUTES)
    },
    async done(): Promise<string | null> {
      const r = current()
      return r ? day.finish(r.ref) : null
    },
    /** Next ▸: stops this todo and starts the next, unless another one was started meanwhile. */
    async next(): Promise<string | null> {
      const r = current()
      return r && day.running.value?.id === r.itemId ? day.startNext() : null
    },
    dismiss() {
      reminder.value = null
    },
    /** Turns OS notifications on (asking for permission) or off. Returns why it couldn't, or null. */
    async setNotify(on: boolean): Promise<string | null> {
      if (!on) {
        notifyOn.value = false
        storage.setItem(STORAGE_KEY, 'off')
        return null
      }
      if (!supported) return 'This browser can’t show notifications here.'
      const permission = notifier.permission() === 'granted' ? 'granted' : await notifier.request()
      if (permission !== 'granted') return 'Notifications are blocked for this site in the browser’s settings.'
      notifyOn.value = true
      storage.setItem(STORAGE_KEY, 'on')
      return null
    },
  }
}

export type Reminders = ReturnType<typeof createReminders>

export const REMINDERS: InjectionKey<Reminders> = Symbol('reminders')

export function useReminders(): Reminders {
  const r = inject(REMINDERS)
  if (!r) throw new Error('No reminders provided')
  return r
}

/** Starts the reminder's checks while the calling component is mounted. */
export function runReminders(r: Reminders) {
  onMounted(r.start)
  onBeforeUnmount(r.stop)
}
