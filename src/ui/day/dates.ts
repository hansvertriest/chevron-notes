import { startOfDay, type LocalDate } from '../../domain'

/** `Wed`, for the "from Wed" tag on carried todos. */
export const weekdayOf = (date: LocalDate) => startOfDay(date).toLocaleDateString('en-GB', { weekday: 'short' })

/** `Sat 5 Dec`, for the Day view's title. */
export const dayTitle = (date: LocalDate) =>
  startOfDay(date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
