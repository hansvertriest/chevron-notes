import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, DomainError, renameBoard } from './board'
import { emptyLinks } from './crossLinks'
import { createInbox, isInbox, looseNotes } from './inbox'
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

  it('counts a cross-board link as linked', () => {
    const b = add(createBoard(ctx), 'alone')
    const links = { ...emptyLinks(), links: [{ id: 'l', type: { canonical: '->', inverse: '->', tone: 'neutral' as const }, from: { boardId: b.id, noteId: b.notes[0]!.id }, to: { boardId: 'x', noteId: 'y' }, createdAt: '' }] }
    expect(looseNotes(b, links)).toEqual([])
  })
})
