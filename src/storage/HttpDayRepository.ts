import type { DayPlan, LocalDate } from '../domain'
import { RepositoryError } from './BoardRepository'
import { DayExistsError, type DayRepository, type SaveDayOptions, type TodoIndexEntry } from './DayRepository'
import { apiRequest } from './http'
import { parseDay, parseDayList, parseTodoIndex } from './serialize'

/** The PoC day repository: one JSON file per date, through the local API in `server/`. */
export class HttpDayRepository implements DayRepository {
  constructor(
    private readonly baseUrl = '/api',
    private readonly fetchFn: typeof fetch = (...args) => fetch(...args),
  ) {}

  async listDays(): Promise<LocalDate[]> {
    const res = await this.request('/days', { method: 'GET' })
    if (!res.ok) throw new RepositoryError(`Listing days failed (${res.status}).`)
    return parseDayList(await res.json())
  }

  async loadDay(date: LocalDate): Promise<DayPlan | null> {
    const res = await this.request(dayPath(date), { method: 'GET' })
    if (res.status === 404) return null
    if (!res.ok) throw new RepositoryError(`Loading the day failed (${res.status}).`)
    return parseDay(await res.json())
  }

  async saveDay(plan: DayPlan, options?: SaveDayOptions): Promise<void> {
    const res = await this.request(dayPath(plan.date) + (options?.create ? '?create=1' : ''), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(plan),
    })
    if (res.status === 409 && options?.create) throw new DayExistsError(plan.date)
    if (!res.ok) throw new RepositoryError(`Saving the day failed (${res.status}).`)
  }

  async todos(): Promise<TodoIndexEntry[]> {
    const res = await this.request('/todos', { method: 'GET' })
    if (!res.ok) throw new RepositoryError(`Loading the todos failed (${res.status}).`)
    return parseTodoIndex(await res.json())
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return apiRequest(this.fetchFn, this.baseUrl + path, init)
  }
}

const dayPath = (date: LocalDate) => `/days/${encodeURIComponent(date)}`
