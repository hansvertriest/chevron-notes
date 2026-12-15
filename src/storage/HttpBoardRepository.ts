import type { Board, BoardId, CrossLinks } from '../domain'
import { BoardNotFoundError, RepositoryError, type BoardRepository, type BoardSummary } from './BoardRepository'
import { apiRequest } from './http'
import { parseBoard, parseLinks, parseSummaries } from './serialize'

/** The PoC repository: boards as JSON files, through the local API in `server/`. */
export class HttpBoardRepository implements BoardRepository {
  constructor(
    private readonly baseUrl = '/api',
    private readonly fetchFn: typeof fetch = (...args) => fetch(...args),
  ) {}

  async list(): Promise<BoardSummary[]> {
    const res = await this.request('/boards', { method: 'GET' })
    if (!res.ok) throw new RepositoryError(`Listing boards failed (${res.status}).`)
    return parseSummaries(await res.json())
  }

  async load(id: BoardId): Promise<Board> {
    const res = await this.request(boardPath(id), { method: 'GET' })
    if (res.status === 404) throw new BoardNotFoundError('This board doesn’t exist (any more).')
    if (!res.ok) throw new RepositoryError(`Loading failed (${res.status}).`)
    return parseBoard(await res.json())
  }

  async save(board: Board): Promise<void> {
    const res = await this.request(boardPath(board.id), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(board),
    })
    if (!res.ok) throw new RepositoryError(`Saving failed (${res.status}).`)
  }

  async delete(id: BoardId): Promise<void> {
    const res = await this.request(boardPath(id), { method: 'DELETE' })
    if (!res.ok && res.status !== 404) throw new RepositoryError(`Deleting failed (${res.status}).`)
  }

  async loadLinks(): Promise<CrossLinks> {
    const res = await this.request('/links', { method: 'GET' })
    if (!res.ok) throw new RepositoryError(`Loading links failed (${res.status}).`)
    return parseLinks(await res.json())
  }

  async saveLinks(links: CrossLinks): Promise<void> {
    const res = await this.request('/links', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(links),
    })
    if (!res.ok) throw new RepositoryError(`Saving links failed (${res.status}).`)
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return apiRequest(this.fetchFn, this.baseUrl + path, init)
  }
}

const boardPath = (id: BoardId) => `/boards/${encodeURIComponent(id)}`
