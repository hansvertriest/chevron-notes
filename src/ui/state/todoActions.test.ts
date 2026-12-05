import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, type Board, type Context } from '../../domain'
import { testContext } from '../../domain/testing'
import { createBoardStore } from './boardStore'
import { FakeBoardRepo } from './fakeRepos'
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
})
