import { describe, expect, it } from 'vitest'
import { createBoard, emptyLinks, INBOX_ID, type Board, type CrossLinks } from '../../domain'
import { testContext } from '../../domain/testing'
import { BoardNotFoundError, RepositoryUnavailableError, type BoardRepository } from '../../storage'
import { createBoardStore } from './boardStore'

class FakeRepo implements BoardRepository {
  stored = new Map<string, Board>()
  failSaves = false
  offline = false
  saves = 0
  async list() {
    if (this.offline) throw new RepositoryUnavailableError('down')
    return [...this.stored.values()].reverse().map((b) => ({ id: b.id, name: b.name, updatedAt: '' }))
  }
  async load(id: string) {
    const b = this.stored.get(id)
    if (!b) throw new BoardNotFoundError('gone')
    return b
  }
  async save(b: Board) {
    this.saves++
    await Promise.resolve()
    if (this.failSaves) throw new Error('disk full')
    this.stored.delete(b.id)
    this.stored.set(b.id, b)
  }
  async delete(id: string) {
    this.stored.delete(id)
  }
  links: CrossLinks = emptyLinks()
  async loadLinks() {
    return this.links
  }
  async saveLinks(links: CrossLinks) {
    await Promise.resolve()
    this.links = links
  }
  /** The one board that isn't the Inbox. */
  get only() {
    return [...this.stored.values()].find((b) => b.id !== INBOX_ID)
  }
  get inbox() {
    return this.stored.get(INBOX_ID)
  }
}

const note = (text: string) => ({ nodes: [{ kind: 'new' as const, text }], links: [] })

/** A store on a repo that already has one topic board, opened. */
async function withTopic() {
  const repo = new FakeRepo()
  const ctx = testContext()
  const topic = createBoard(ctx, 'Topic')
  await repo.save(topic)
  repo.saves = 0
  const store = createBoardStore(repo, ctx)
  await store.load(topic.id)
  repo.saves = 0
  return { repo, store }
}

describe('boardStore', () => {
  it('loads, adds a chain and saves it', async () => {
    const { repo, store } = await withTopic()
    expect(store.loadState.value).toBe('ready')
    store.addChain(note('a'))
    expect(store.saveState.value).toBe('saving')
    await store.whenSaved()
    expect(store.saveState.value).toBe('saved')
    expect(repo.only?.notes.map((n) => n.text)).toEqual(['a'])
  })

  it('reports an offline API', async () => {
    const repo = new FakeRepo()
    repo.offline = true
    const store = createBoardStore(repo, testContext())
    await store.load()
    expect(store.loadState.value).toBe('offline')
  })

  it('keeps unsaved notes after a failed save and saves them on retry', async () => {
    const repo = new FakeRepo()
    const store = createBoardStore(repo, testContext())
    await store.load()
    repo.failSaves = true
    const { createdNoteIds } = store.addChain(note('a'))
    await store.whenSaved()
    expect(store.saveState.value).toBe('failed')
    expect([...store.unsavedNoteIds.value]).toEqual(createdNoteIds)
    repo.failSaves = false
    await store.retrySave()
    expect(store.saveState.value).toBe('saved')
    expect(store.unsavedNoteIds.value.size).toBe(0)
  })

  it('saves changes made during a save right after it', async () => {
    const { repo, store } = await withTopic()
    store.addChain(note('a'))
    store.addChain(note('b'))
    store.addChain(note('c'))
    await store.whenSaved()
    expect(repo.only?.notes).toHaveLength(3)
    expect(repo.saves).toBe(2)
  })

  it('opens the preferred board, else the Inbox as the home page', async () => {
    const repo = new FakeRepo()
    const ctx = testContext()
    const a = createBoard(ctx, 'A')
    const b = createBoard(ctx, 'B')
    await repo.save(a)
    await repo.save(b)
    const store = createBoardStore(repo, ctx)
    await store.load(a.id)
    expect(store.board.value.name).toBe('A')
    await store.load('unknown')
    expect(store.board.value.id).toBe(INBOX_ID)
    expect(store.boards.value.map((s) => s.name)).toEqual(['Inbox', 'B', 'A'])
  })

  it('creates, switches, renames and deletes boards', async () => {
    const { repo, store } = await withTopic()
    store.addChain(note('first'))
    const first = store.board.value.id
    expect(await store.newBoard('Second')).toBe(true)
    await store.whenSaved()
    expect(store.board.value.notes).toEqual([])
    expect(repo.stored.get(first)?.notes).toHaveLength(1)
    expect(store.boards.value.map((s) => s.name)).toEqual(['Second', 'Topic', 'Inbox'])

    store.renameBoard('Renamed')
    await store.whenSaved()
    expect(store.boards.value[0]!.name).toBe('Renamed')

    await store.open(first)
    expect(store.board.value.notes.map((n) => n.text)).toEqual(['first'])

    await store.deleteOpenBoard()
    expect(repo.stored.has(first)).toBe(false)
    expect(store.board.value.name).toBe('Renamed')
    await store.deleteOpenBoard()
    expect(store.boards.value.map((s) => s.name)).toEqual(['Inbox'])
    expect(store.board.value.id).toBe(INBOX_ID)
    await expect(store.deleteOpenBoard()).rejects.toThrow('can’t be deleted')
    expect(store.loadState.value).toBe('ready')
  })

  it('does not switch away from a board whose save failed', async () => {
    const repo = new FakeRepo()
    const store = createBoardStore(repo, testContext())
    await store.load()
    repo.failSaves = true
    store.addChain(note('a'))
    await store.whenSaved()
    const id = store.board.value.id
    expect(await store.newBoard('Other')).toBe(false)
    expect(store.board.value.id).toBe(id)
  })

  it('creates the Inbox on first load and opens it when there is no other board', async () => {
    const repo = new FakeRepo()
    const store = createBoardStore(repo, testContext())
    await store.load()
    expect(repo.inbox?.name).toBe('Inbox')
    expect(store.board.value.id).toBe(INBOX_ID)
    expect(store.inboxCount.value).toBe(0)
  })

  it('captures onto the Inbox from another board, and on the Inbox itself', async () => {
    const { repo, store } = await withTopic()
    const topic = store.board.value.id
    await store.capture('TODO: call Sam?')
    expect(repo.inbox?.notes.map((n) => [n.text, n.labels])).toEqual([['call Sam', ['question', 'todo']]])
    expect(store.board.value.id).toBe(topic)
    expect(store.board.value.notes).toEqual([])
    expect(store.inboxCount.value).toBe(1)
    expect(store.boards.value[0]!.id).toBe(topic)

    await store.open(INBOX_ID)
    await store.capture('second')
    await store.whenSaved()
    expect(repo.inbox?.notes).toHaveLength(2)
    expect(store.inboxCount.value).toBe(2)
  })

  it('moves a note from the open board to another one', async () => {
    const { repo, store } = await withTopic()
    const topic = store.board.value.id
    await store.open(INBOX_ID)
    await store.capture('idea')
    const id = store.board.value.notes[0]!.id
    expect(await store.moveNoteTo(id, topic)).toBe(0)
    await store.whenSaved()
    expect(repo.inbox?.notes).toEqual([])
    expect(repo.stored.get(topic)?.notes.map((n) => n.text)).toEqual(['idea'])
    expect(store.inboxCount.value).toBe(0)
  })

  it('moves a linked note and keeps its relations as cross-board links', async () => {
    const { repo, store } = await withTopic()
    const topic = store.board.value.id
    await store.open(INBOX_ID)
    store.addChain({ nodes: [{ kind: 'new', text: 'a' }, { kind: 'new', text: 'b' }], links: [{ typeId: 'blocked-by', canonical: true }] })
    await store.whenSaved()
    const b = store.board.value.notes.find((n) => n.text === 'b')!
    expect(await store.moveNoteTo(b.id, topic)).toBe(1)
    await store.whenSaved()
    expect(repo.inbox?.relations).toEqual([])
    expect(repo.links.links).toHaveLength(1)
    expect(repo.links.links[0]!.to).toEqual({ boardId: topic, noteId: b.id })
    // Seen from the Inbox: a's link to b on the topic board.
    expect(store.crossLinks.value.map((c) => [c.boardName, c.text])).toEqual([['Topic', 'b']])
  })

  it('links across boards, unlinks, and drops links with a deleted note', async () => {
    const { repo, store } = await withTopic()
    const topic = store.board.value.id
    store.addChain({ nodes: [{ kind: 'new', text: 'here' }], links: [] })
    await store.whenSaved()
    await store.capture('there')
    const there = repo.inbox!.notes[0]!
    const here = store.board.value.notes[0]!
    const link = await store.linkAcross(here.id, { boardId: INBOX_ID, noteId: there.id }, 'answered-by', false)
    expect(link!.from).toEqual({ boardId: INBOX_ID, noteId: there.id })
    await store.whenLinksSaved()
    expect(repo.links.links).toHaveLength(1)
    expect(store.crossLinks.value[0]!.noteId).toBe(here.id)

    await store.unlinkAcross(link!.id)
    expect(repo.links.links).toEqual([])

    await store.linkAcross(here.id, { boardId: INBOX_ID, noteId: there.id }, 'plain', true)
    store.deleteNote(here.id)
    await store.whenLinksSaved()
    expect(repo.links.links).toEqual([])
    expect(store.board.value.id).toBe(topic)
  })

  it('moves a note’s whole graph', async () => {
    const { repo, store } = await withTopic()
    const topic = store.board.value.id
    await store.open(INBOX_ID)
    store.addChain({ nodes: [{ kind: 'new', text: 'a' }, { kind: 'new', text: 'b' }], links: [{ typeId: 'blocked-by', canonical: true }] })
    await store.whenSaved()
    const a = store.board.value.notes.find((n) => n.text === 'a')!
    expect(await store.moveNoteTo(a.id, topic, true)).toBe(0)
    await store.whenSaved()
    expect(repo.inbox?.notes).toEqual([])
    expect(repo.stored.get(topic)?.relations).toHaveLength(1)
    expect(repo.links.links).toEqual([])
  })

  it('reads every board for the home page and closes a TODO on another board', async () => {
    const { repo, store } = await withTopic()
    const topic = store.board.value.id
    store.addChain({ nodes: [{ kind: 'new', text: 'ship it', labels: ['todo'] }], links: [] })
    await store.whenSaved()
    await store.open(INBOX_ID)
    await store.loadAllBoards()
    expect(store.allBoards.value.map((b) => b.name).sort()).toEqual(['Inbox', 'Topic'])
    const todo = store.allBoards.value.find((b) => b.id === topic)!.notes[0]!
    await store.setLabelsOn(topic, todo.id, [])
    expect(repo.stored.get(topic)?.notes[0]?.labels).toBeUndefined()
    expect(store.allBoards.value.find((b) => b.id === topic)!.notes[0]!.labels).toBeUndefined()
  })
})
