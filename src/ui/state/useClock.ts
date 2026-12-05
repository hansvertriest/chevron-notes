import { onBeforeUnmount, shallowRef, type Ref } from 'vue'

/**
 * The current time, ticking every `everyMs` while the component lives, and
 * at once when the tab becomes visible again (timers are throttled while it
 * is hidden).
 */
export function useClock(everyMs = 30_000): Ref<Date> {
  const now = shallowRef(new Date())
  const tick = () => (now.value = new Date())
  const timer = window.setInterval(tick, everyMs)
  const onVisible = () => document.visibilityState === 'visible' && tick()
  document.addEventListener('visibilitychange', onVisible)
  onBeforeUnmount(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
  })
  return now
}
