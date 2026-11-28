import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, DomainError, type ChainPlan } from './board'
import {
  addCrossLink,
  emptyLinks,
  linksOfNote,
  linksOnBoard,
  moveNote,
  otherEnd,
  removeLinksOfBoard,
  removeLinksOfNote,
  typeOf,
} from './crossLinks'
import { looseNotes } from './inbox'
import { STARTER_RELATION_TYPES } from './relationTypes'
import { testContext } from './testing'
import type { Board } from './types'

const ctx = testContext()
const blocked = typeOf(STARTER_RELATION_TYPES.find((t) => t.id === 'blocked-by')!)

/** `a -blocked-by> b -blocked-by> c …` */
function board(name: string, ...texts: string[]): Board {
  const plan: ChainPlan = {
    nodes: texts.map((text) => ({ kind: 'new', text })),
    links: texts.slice(1).map(() => ({ typeId: 'blocked-by', canonical: true })),
  }
  return applyChain(createBoard(ctx, name), plan, ctx).board
}
const ref = (b: Board, text: string) => ({ boardId: b.id, noteId: b.notes.find((n) => n.text === text)!.id })

describe('cross-board links', () => {
  it('links notes on two boards, once, in canonical direction', () => {
    const a = board('A', 'x')
    const b = board('B', 'y')
    let r = addCrossLink(emptyLinks(), ref(a, 'x'), ref(b, 'y'), blocked, false, ctx)
    expect(r.link!.from).toEqual(ref(b, 'y'))
    expect(r.link!.to).toEqual(ref(a, 'x'))
    r = addCrossLink(r.links, ref(a, 'x'), ref(b, 'y'), blocked, false, ctx)
    expect(r.link).toBeNull()
    expect(r.links.links).toHaveLength(1)
    expect(linksOnBoard(r.links, a.id)).toHaveLength(1)
    expect(otherEnd(r.links.links[0]!, a.id)).toEqual(ref(b, 'y'))
  })

  it('refuses a link within one board', () => {
    const a = board('A', 'x', 'y')
    expect(() => addCrossLink(emptyLinks(), ref(a, 'x'), ref(a, 'y'), blocked, true, ctx)).toThrow(DomainError)
  })

  it('removes the links of a note or a board', () => {
    const a = board('A', 'x')
    const b = board('B', 'y', 'z')
    let links = addCrossLink(emptyLinks(), ref(a, 'x'), ref(b, 'y'), blocked, true, ctx).links
    links = addCrossLink(links, ref(a, 'x'), ref(b, 'z'), blocked, true, ctx).links
    expect(removeLinksOfNote(links, ref(b, 'y')).links).toHaveLength(1)
    expect(removeLinksOfBoard(links, a.id).links).toEqual([])
  })
})

describe('moveNote', () => {
  it('moves an unlinked note, keeping id, date and labels', () => {
    const a = applyChain(createBoard(ctx), { nodes: [{ kind: 'new', text: 'idea', labels: ['todo'] }], links: [] }, ctx).board
    const note = a.notes[0]!
    const r = moveNote(a, createBoard(ctx), note.id, emptyLinks(), ctx)
    expect(r.source.notes).toEqual([])
    expect(r.target.notes).toEqual([note])
    expect(r.links.links).toEqual([])
    expect(r.linked).toBe(0)
  })

  it('turns the note’s relations into cross-board links', () => {
    const a = board('A', 'top', 'mid', 'low') // top -blocked-by> mid -blocked-by> low
    const b = createBoard(ctx, 'B')
    const r = moveNote(a, b, ref(a, 'mid').noteId, emptyLinks(), ctx)
    expect(r.linked).toBe(2)
    expect(r.source.relations).toEqual([])
    const mid = { boardId: b.id, noteId: r.noteId }
    expect(linksOfNote(r.links, mid).map((l) => [l.from, l.type.canonical, l.to])).toEqual([
      [ref(a, 'top'), 'blocked-by', mid],
      [mid, 'blocked-by', ref(a, 'low')],
    ])
    // Linked across, so neither the moved note nor its old neighbours are in an inbox.
    expect(looseNotes(r.target, r.links)).toEqual([])
    expect(looseNotes(r.source, r.links)).toEqual([])
  })

  it('takes its cross-board links along, and makes them relations when both ends meet', () => {
    const a = board('A', 'x')
    const b = board('B', 'y')
    const c = board('C', 'z')
    let links = addCrossLink(emptyLinks(), ref(a, 'x'), ref(b, 'y'), blocked, true, ctx).links
    links = addCrossLink(links, ref(a, 'x'), ref(c, 'z'), blocked, true, ctx).links
    const r = moveNote(a, b, ref(a, 'x').noteId, links, ctx)
    // x -> y is now within B: a normal relation, with B's own blocked-by type.
    expect(r.target.relations.map((rel) => [rel.typeId, rel.from, rel.to])).toEqual([['blocked-by', r.noteId, ref(b, 'y').noteId]])
    // x -> z still crosses, now from B.
    expect(r.links.links.map((l) => [l.from, l.to])).toEqual([[{ boardId: b.id, noteId: r.noteId }, ref(c, 'z')]])
  })

  it('adds a relation type the target doesn’t have', () => {
    const a = board('A', 'x')
    const b = { ...createBoard(ctx, 'B'), relationTypes: [] }
    const withY = applyChain(b, { nodes: [{ kind: 'new', text: 'y' }], links: [] }, ctx).board
    const links = addCrossLink(emptyLinks(), ref(a, 'x'), ref(withY, 'y'), { canonical: 'feeds', inverse: 'fed-by', tone: 'positive' }, true, ctx).links
    const r = moveNote(a, withY, ref(a, 'x').noteId, links, ctx)
    expect(r.target.relationTypes.map((t) => t.canonical)).toEqual(['feeds'])
    expect(r.target.relations).toHaveLength(1)
  })

  it('reuses a note with the same text on the target and merges labels', () => {
    const a = applyChain(createBoard(ctx), { nodes: [{ kind: 'new', text: 'Idea', labels: ['question'] }], links: [] }, ctx).board
    const b = board('B', 'idea')
    const r = moveNote(a, b, a.notes[0]!.id, emptyLinks(), ctx)
    expect(r.target.notes).toHaveLength(1)
    expect(r.noteId).toBe(b.notes[0]!.id)
    expect(r.target.notes[0]!.labels).toEqual(['question'])
  })

  it('refuses a move to the same board or of a missing note', () => {
    const a = board('A', 'x')
    expect(() => moveNote(a, a, a.notes[0]!.id, emptyLinks(), ctx)).toThrow(DomainError)
    expect(() => moveNote(a, createBoard(ctx), 'nope', emptyLinks(), ctx)).toThrow(DomainError)
  })
})
