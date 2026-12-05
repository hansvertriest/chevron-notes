import { RepositoryUnavailableError } from './BoardRepository'

/** Set by `server/app.ts` on every response. */
const API_HEADER = 'X-Chevron-Api'

/**
 * A request to the local API. Throws `RepositoryUnavailableError` when the
 * API can't be reached, including when something else (such as the Vite dev
 * proxy, reporting that the API isn't running) answers instead.
 */
export async function apiRequest(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetchFn(url, init)
  } catch (e) {
    throw new RepositoryUnavailableError(e instanceof Error ? e.message : 'The local API is unreachable.')
  }
  if (!res.headers.has(API_HEADER)) throw new RepositoryUnavailableError('The local API is unreachable.')
  return res
}
