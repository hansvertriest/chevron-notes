import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, type Board, type Context } from '../../domain'
import { testContext } from '../../domain/testing'
import { createBoardStore } from './boardStore'
import { FakeBoardRepo, gate } from './fakeRepos'
import { createTodoActions } from './todoActions'

/** A board with one TODO note, stored in the repo. */
async function boardWithTodo(repo: FakeBoardRepo, ctx: Context, name: string) {
  const r = applyChain(createBoard(ctx, name), { nodes: [{ kind: 'new', text: `${name} task`, labels: ['todo'] }], links: [] }, ctx)
  await repo.save(r.board)
  return { board: r.board, noteId: r.createdNoteIds[0]! }
}

const note = (b: Board | undefined, id: string) => b?.notes.find((n) => n.id === id)

describe('todoActions', () => {
  it('changes a note on the open board through the board store', async () => {
    const ctx = testContext()
    const repo = new FakeBoardRepo()
    const { board, noteId } = await boardWithTodo(repo, ctx, 'Open')
    const store = createBoardStore(repo, ctx)
    await store.load(board.id)
    const actions = createTodoActions(store, repo)

    await actions.setDone({ boardId: board.id, noteId }, true)
    expect(note(store.board.value, noteId)?.labels).toBeUndefined()
    await actions.setEstimate({ boardId: board.id, noteId }, 25)
    expect(note(store.board.value, noteId)?.estimate).toBe(25)
    await store.whenSaved()
    expect(note(repo.stored.get(board.id), noteId)?.estimate).toBe(25)
  })

  it('loads, changes and saves a note on another board', async () => {
    const ctx = testContext()
    const repo = new FakeBoardRepo()
    const other = await boardWithTodo(repo, ctx, 'Other')
    const open = await boardWithTodo(repo, ctx, 'Open')
    const store = createBoardStore(repo, ctx)
    await store.load(open.board.id)
    const actions = createTodoActions(store, repo)
    const ref = { boardId: other.board.id, noteId: other.noteId }

    // Two writes in a row both land: the second waits for the first.
    void actions.setDone(ref, true)
    void actions.setEstimate(ref, 10)
    await actions.whenWritten()
    expect(note(repo.stored.get(other.board.id), other.noteId)).toMatchObject({ estimate: 10 })
    expect(note(repo.stored.get(other.board.id), other.noteId)?.labels).toBeUndefined()
    // The open board is untouched.
    expect(note(store.board.value, open.noteId)?.labels).toEqual(['todo'])

    await actions.setDone(ref, false)
    expect(note(repo.stored.get(other.board.id), other.noteId)?.labels).toEqual(['todo'])
  })

  it('reads the open board live and others from the repo, null when gone', async () => {
    const ctx = testContext()
    const repo = new FakeBoardRepo()
    const other = await boardWithTodo(repo, ctx, 'Other')
    const store = createBoardStore(repo, ctx)
    await store.load(other.board.id)
    const actions = createTodoActions(store, repo)
    expect(await actions.readBoard(other.board.id)).toBe(store.board.value)
    expect(await actions.readBoard('missing')).toBeNull()
    await expect(actions.setDone({ boardId: 'missing', noteId: 'x' }, true)).rejects.toThrow()
  })

  it('opens a board only after a write to it has landed, so a done stays done', async () => {
    const ctx = testContext()
    const repo = new FakeBoardRepo()
    const other = await boardWithTodo(repo, ctx, 'Other')
    const open = await boardWithTodo(repo, ctx, 'Open')
    const store = createBoardStore(repo, ctx)
    await store.load(open.board.id)
    const actions = createTodoActions(store, repo)

    const save = gate()
    repo.saveGate = save.promise
    const done = actions.setDone({ boardId: other.board.id, noteId: other.noteId }, true)
    await new Promise((r) => setTimeout(r))
    repo.saveGate = null
    const opening = store.open(other.board.id)
    // The board is read while the write is still on its way.
    await new Promise((r) => setTimeout(r))
    save.open()
    await Promise.all([done, opening])
    expect(note(store.board.value, other.noteId)?.labels).toBeUndefined()

    // A later edit on that board saves the done with it.
    store.setNoteEstimate(other.noteId, 5)
    await store.whenSaved()
    expect(note(repo.stored.get(other.board.id), other.noteId)).toMatchObject({ estimate: 5 })
    expect(note(repo.stored.get(other.board.id), other.noteId)?.labels).toBeUndefined()
  })

  it('applies a write to a board that is loading through the store once it has loaded', async () => {
    const ctx = testContext()
    const repo = new FakeBoardRepo()
    const other = await boardWithTodo(repo, ctx, 'Other')
    const open = await boardWithTodo(repo, ctx, 'Open')
    const store = createBoardStore(repo, ctx)
    await store.load(open.board.id)
    const actions = createTodoActions(store, repo)

    const load = gate()
    repo.loadGate = load.promise
    const opening = store.open(other.board.id)
    await new Promise((r) => setTimeout(r))
    repo.loadGate = null
    const done = actions.setDone({ boardId: other.board.id, noteId: other.noteId }, true)
    load.open()
    await Promise.all([done, opening])
    expect(store.board.value.id).toBe(other.board.id)
    expect(note(store.board.value, other.noteId)?.labels).toBeUndefined()
    await store.whenSaved()
    expect(note(repo.stored.get(other.board.id), other.noteId)?.labels).toBeUndefined()
  })
})
