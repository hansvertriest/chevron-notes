import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { localDate, type LocalDate } from '../../domain'

/**
 * The current time, ticking every `everyMs` while the component lives, and
 * at once when the tab becomes visible again (timers are throttled while it
 * is hidden). `everyMs` may be a getter, to tick faster only when needed.
 */
export function useClock(everyMs: number | (() => number) = 30_000): Ref<Date> {
  const now = shallowRef(new Date())
  const tick = () => (now.value = new Date())
  let timer = 0
  const stopWatch = watch(
    typeof everyMs === 'function' ? everyMs : () => everyMs,
    (ms) => {
      clearInterval(timer)
      tick()
      timer = window.setInterval(tick, ms)
    },
    { immediate: true },
  )
  const onVisible = () => document.visibilityState === 'visible' && tick()
  document.addEventListener('visibilitychange', onVisible)
  onBeforeUnmount(() => {
    stopWatch()
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
  })
  return now
}

/**
 * Calls `onNewDay` when the clock's local date changes (midnight while the
 * app stays open), not on every tick. Returns the watch's stop handle.
 */
export function onDateChange(now: Readonly<Ref<Date>>, onNewDay: (date: LocalDate) => void) {
  return watch(
    () => localDate(now.value),
    (date, before) => {
      if (date !== before) onNewDay(date)
    },
  )
}
