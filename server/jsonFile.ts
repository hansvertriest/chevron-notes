import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * One JSON document as a file. Writes go to a temporary file first and are
 * renamed over the old one, so a crash never leaves half a document behind.
 * Writes are queued so two saves can't interleave.
 */
export class JsonFile {
  private queue: Promise<unknown> = Promise.resolve()

  readonly path: string

  constructor(path: string) {
    this.path = path
  }

  /** The stored JSON text, or null when there is no file yet. */
  async read(): Promise<string | null> {
    try {
      return await readFile(this.path, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  write(json: string): Promise<void> {
    return this.enqueue(() => this.replace(json))
  }

  /**
   * Writes the document only when there is no file yet. False when there
   * was one. Queued with the writes, so nothing can land between the check
   * and the write.
   */
  create(json: string): Promise<boolean> {
    return this.enqueue(async () => {
      if ((await this.read()) !== null) return false
      await this.replace(json)
      return true
    })
  }

  private async replace(json: string) {
    await mkdir(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.${process.pid}.tmp`
    await writeFile(tmp, json, 'utf8')
    await rename(tmp, this.path)
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => {})
    return next
  }
}
