import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { JsonFile } from './jsonFile.ts'

/** A stored document, parsed, with the time its file last changed. */
export interface JsonEntry {
  id: string
  data: unknown
  updatedAt: string
}

/** Board ids become file names, so only these characters get through. */
export const BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/

/** Days are stored by their local date, `YYYY-MM-DD`. */
export const DAY_ID = /^\d{4}-\d{2}-\d{2}$/

/**
 * A folder of JSON documents, one file each: `<dir>/<id>.json`. Used for
 * boards and for days. Ids must match `idPattern`, which keeps them plain
 * file names. Each file is written through its own `JsonFile`, so saves to
 * one document never wait on another.
 */
export class JsonFolder {
  private readonly files = new Map<string, JsonFile>()

  readonly dir: string
  private readonly idPattern: RegExp

  constructor(dir: string, idPattern: RegExp) {
    this.dir = dir
    this.idPattern = idPattern
  }

  isId(id: string): boolean {
    return this.idPattern.test(id)
  }

  private file(id: string): JsonFile {
    if (!this.isId(id)) throw new Error(`Bad id: ${id}`)
    let f = this.files.get(id)
    if (!f) this.files.set(id, (f = new JsonFile(join(this.dir, `${id}.json`))))
    return f
  }

  /** The ids of every stored document, in no particular order. */
  async ids(): Promise<string[]> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
    return names.map((n) => (n.endsWith('.json') ? n.slice(0, -5) : '')).filter((id) => this.isId(id))
  }

  /** Every document, most recently changed first. Unreadable files are skipped. */
  async entries(): Promise<JsonEntry[]> {
    const out: JsonEntry[] = []
    for (const id of await this.ids()) {
      const path = join(this.dir, `${id}.json`)
      try {
        const data: unknown = JSON.parse(await readFile(path, 'utf8'))
        const { mtime } = await stat(path)
        out.push({ id, data, updatedAt: mtime.toISOString() })
      } catch {
        // A half-edited or foreign file is not one of ours; leave it alone.
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  read(id: string): Promise<string | null> {
    return this.file(id).read()
  }

  write(id: string, json: string): Promise<void> {
    return this.file(id).write(json)
  }

  /** Writes a new document; false (and nothing written) when it already exists. */
  create(id: string, json: string): Promise<boolean> {
    return this.file(id).create(json)
  }

  /** True when there was a document to delete. */
  async remove(id: string): Promise<boolean> {
    const f = this.file(id)
    if ((await f.read()) === null) return false
    await rm(f.path, { force: true })
    return true
  }

  /**
   * Moves a lone file of an earlier version into the folder, named after the
   * `id` inside it. Does nothing when there is no such file.
   */
  async adopt(legacyPath: string): Promise<string | null> {
    let json: string
    try {
      json = await readFile(legacyPath, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
    const id = (JSON.parse(json) as { id?: unknown }).id
    if (typeof id !== 'string' || !this.isId(id)) throw new Error(`${legacyPath} has no usable id`)
    await mkdir(this.dir, { recursive: true })
    await rename(legacyPath, join(this.dir, `${id}.json`))
    return id
  }
}
