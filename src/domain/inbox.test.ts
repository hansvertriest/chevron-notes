import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, DomainError, renameBoard } from './board'
import { createInbox, isInbox, looseNotes, moveNote } from './inbox'
import { INBOX_ID } from './types'
import { PLAIN_TYPE_ID } from './relationTypes'
import { testContext } from './testing'

const ctx = testContext()
const add = (board: ReturnType<typeof createBoard>, ...texts: string[]) =>
  applyChain(
    board,
    {
      nodes: texts.map((text) => ({ kind: 'new' as const, text })),
      links: texts.slice(1).map(() => ({ typeId: PLAIN_TYPE_ID, canonical: true })),
    },
    ctx,
  ).board

describe('the Inbox board', () => {
  it('has a fixed id and name and can’t be renamed', () => {
    const inbox = createInbox(ctx)
    expect(inbox.id).toBe(INBOX_ID)
    expect(inbox.name).toBe('Inbox')
    expect(isInbox(inbox)).toBe(true)
    expect(isInbox(createBoard(ctx))).toBe(false)
    expect(() => renameBoard(inbox, 'Other')).toThrow(DomainError)
  })
})

describe('looseNotes', () => {
  it('is every note without a relation, and a note leaves it once linked', () => {
    let b = add(createBoard(ctx), 'alone')
    b = add(b, 'a', 'b')
    expect(looseNotes(b).map((n) => n.text)).toEqual(['alone'])
  })
})

describe('moveNote', () => {
  it('moves a note to the target, keeping id, date and labels', () => {
    const source = applyChain(createBoard(ctx), { nodes: [{ kind: 'new', text: 'idea', labels: ['todo'] }], links: [] }, ctx).board
    const note = source.notes[0]!
    const r = moveNote(source, createBoard(ctx), note.id)
    expect(r.source.notes).toEqual([])
    expect(r.target.notes).toEqual([note])
    expect(r.noteId).toBe(note.id)
    expect(r.droppedRelations).toBe(0)
  })

  it('drops the note’s relations on the source', () => {
    const source = add(createBoard(ctx), 'a', 'b', 'c')
    const b = source.notes.find((n) => n.text === 'b')!
    const r = moveNote(source, createBoard(ctx), b.id)
    expect(r.droppedRelations).toBe(2)
    expect(r.source.relations).toEqual([])
    expect(looseNotes(r.target).map((n) => n.text)).toEqual(['b'])
  })

  it('reuses a note with the same text on the target and merges labels', () => {
    const source = applyChain(createBoard(ctx), { nodes: [{ kind: 'new', text: 'Idea', labels: ['question'] }], links: [] }, ctx).board
    const target = add(createBoard(ctx), 'idea')
    const r = moveNote(source, target, source.notes[0]!.id)
    expect(r.target.notes).toHaveLength(1)
    expect(r.noteId).toBe(target.notes[0]!.id)
    expect(r.target.notes[0]!.labels).toEqual(['question'])
  })

  it('refuses a move to the same board or of a missing note', () => {
    const b = add(createBoard(ctx), 'a')
    expect(() => moveNote(b, b, b.notes[0]!.id)).toThrow(DomainError)
    expect(() => moveNote(b, createBoard(ctx), 'nope')).toThrow(DomainError)
  })
})
