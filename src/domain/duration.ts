/**
 * Formatting for durations and times of day, as the Day view and the bar show
 * them. Minutes of the day count from 00:00 local time.
 */

/** `5m`, `1h`, `1h30m`; never negative, and rounded to whole minutes. */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  const h = Math.floor(m / 60)
  const rest = m % 60
  if (h === 0) return `${rest}m`
  return rest === 0 ? `${h}h` : `${h}h${String(rest).padStart(2, '0')}m`
}

/** `07:00`, `11:20`, and `24:00` for the end of the day. */
export function formatClock(minuteOfDay: number): string {
  const m = Math.max(0, Math.min(24 * 60, Math.round(minuteOfDay)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** `11:00–11:20` for a block that starts at 11:00 and lasts 20 minutes. */
export function formatSpan(start: number, minutes: number): string {
  return `${formatClock(start)}–${formatClock(start + minutes)}`
}

/** A running timer: `4:05`, or `1:02:05` from an hour on. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}
