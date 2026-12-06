import { describe, expect, it } from 'vitest'
import { applyChain, createBoard, PLAIN_TYPE_ID, type Board } from '../domain'
import { testContext } from '../domain/testing'
import { applyPick, completionContext, relationInsert, relationOptions } from './completion'
import { parseChain, parseEstimate, readEstimateField, type NodeSegment } from './parse'
import { resolveChain } from './resolve'

function boardWith(...texts: string[]): Board {
  const ctx = testContext()
  return texts.reduce(
    (b, text) => applyChain(b, { nodes: [{ kind: 'new', text }], links: [] }, ctx).board,
    createBoard(ctx),
  )
}

describe('parseChain', () => {
  it('reads a single note', () => {
    expect(parseChain('Performance issue')).toEqual([
      { kind: 'node', text: 'Performance issue', ref: false, labels: [], start: 0, end: 17 },
    ])
  })

  it('splits a chain into nodes and relations', () => {
    const segs = parseChain('@raising max -blocked-by> restart -blocks> logging -IMPROVES> @perf')
    expect(segs.map((s) => (s.kind === 'node' ? `${s.ref ? '@' : ''}${s.text}` : `-${s.name}>`))).toEqual([
      '@raising max',
      '-blocked-by>',
      'restart',
      '-blocks>',
      'logging',
      '-improves>',
      '@perf',
    ])
  })

  it('reads -> as a plain link', () => {
    expect(parseChain('a -> b')[1]).toMatchObject({ kind: 'relation', name: null })
  })

  it('keeps dashes without a space before them as text', () => {
    expect(parseChain('e-mail a->b x -y')).toHaveLength(1)
    expect(parseChain('a - b')).toHaveLength(1)
  })

  it('strips TODO: and a trailing ? and labels the node', () => {
    const segs = parseChain('Redis or in-memory?? -answered-by> @pool size ? -> TODO:@pool -> TODO: plain')
    expect(segs.filter((s) => s.kind === 'node').map((s) => [s.text, s.ref, s.labels])).toEqual([
      ['Redis or in-memory', false, ['question']],
      ['pool size', true, ['question']],
      ['pool', true, ['todo']],
      ['plain', false, ['todo']],
    ])
    expect(parseChain('why? because')[0]).toMatchObject({ text: 'why? because', labels: [] })
  })

  it('keeps an unfinished relation as an empty node at the end', () => {
    expect(parseChain('a -improves> ').at(-1)).toMatchObject({ kind: 'node', text: '' })
  })
})

describe('resolveChain', () => {
  const board = boardWith('raising max_connections limit', 'server-side performance', 'performance budget')

  it('resolves the scope example', () => {
    const r = resolveChain(
      board,
      '@raising max_connections limit -blocked-by> having to restart the server -blocks> enabling better database logging -improves> @server-side',
    )
    expect(r.errors).toEqual([])
    expect(r.newNoteCount).toBe(2)
    expect(r.relationCount).toBe(3)
    expect(r.parts.map((p) => p.status)).toEqual(['ref', 'known', 'new', 'known', 'new', 'known', 'ref'])
    expect(r.plan?.links).toEqual([
      { typeId: 'blocked-by', canonical: true },
      { typeId: 'blocked-by', canonical: false },
      { typeId: 'improved-by', canonical: false },
    ])
    expect(r.plan?.nodes[0]).toEqual({ kind: 'existing', id: board.notes[0]!.id, labels: [] })
  })

  it('reuses notes with the same text', () => {
    const r = resolveChain(board, 'Raising MAX_connections limit -> new idea')
    expect(r.parts[0]).toMatchObject({ status: 'reuse', display: 'raising max_connections limit' })
    expect(r.newNoteCount).toBe(1)
  })

  it('reports references that match none or several notes', () => {
    expect(resolveChain(board, '@nothing').errors[0]).toMatch(/No note matches/)
    expect(resolveChain(board, '@performance').errors[0]).toMatch(/matches 2 notes/)
    expect(resolveChain(board, '@performance').plan).toBeNull()
  })

  it('reports relations without a note on both sides', () => {
    expect(resolveChain(board, 'a -improves> ').errors).toEqual(['The chain ends with a relation: add a note after it.'])
    expect(resolveChain(board, ' -improves> b').errors).toEqual(['A relation needs a note on both sides.'])
  })

  it('lists unknown relation names and gives no plan', () => {
    const r = resolveChain(board, 'a -depends-on> b')
    expect(r.unknownNames).toEqual(['depends-on'])
    expect(r.errors).toEqual([])
    expect(r.plan).toBeNull()
  })

  it('refuses a note linked to itself', () => {
    expect(resolveChain(board, 'a -> A').errors).toEqual(['A note can’t relate to itself.'])
  })

  it('passes labels on to the plan, for new and existing notes', () => {
    const r = resolveChain(board, 'is it the pool? -caused-by> TODO:@raising max')
    expect(r.parts[0]).toMatchObject({ status: 'new', display: 'is it the pool' })
    expect(r.plan?.nodes).toEqual([
      { kind: 'new', text: 'is it the pool', labels: ['question'] },
      { kind: 'existing', id: board.notes[0]!.id, labels: ['todo'] },
    ])
  })

  it('gives no plan for empty input', () => {
    expect(resolveChain(board, '   ').plan).toBeNull()
  })

  it('fans out from the note before the first /', () => {
    const empty = createBoard(testContext())
    const r = resolveChain(empty, 'x -> a /-> b /-improves> c -> d')
    expect(r.plan?.links).toEqual([
      { typeId: PLAIN_TYPE_ID, canonical: true },
      { typeId: PLAIN_TYPE_ID, canonical: true },
      { typeId: 'improved-by', canonical: false, from: 1 },
      { typeId: PLAIN_TYPE_ID, canonical: true },
    ])
    const { board: next } = applyChain(empty, r.plan!, testContext())
    const text = (id: string) => next.notes.find((n) => n.id === id)!.text
    expect(next.relations.map((rel) => `${text(rel.from)}>${text(rel.to)}`)).toEqual(['x>a', 'a>b', 'c>a', 'c>d'])
  })

  it('refuses a fan back to its own note', () => {
    expect(resolveChain(board, 'a /-> b /-> A').errors).toEqual(['A note can’t relate to itself.'])
  })

  it('builds a plan the model accepts', () => {
    const r = resolveChain(board, 'x -> y -> X')
    const applied = applyChain(board, r.plan!, testContext())
    expect(applied.createdNoteIds).toHaveLength(2)
    expect(applied.board.relations.every((rel) => rel.typeId === PLAIN_TYPE_ID)).toBe(true)
  })
})

describe('completionContext', () => {
  const board = boardWith('raising max_connections limit')

  it('asks for a relation after a space and a dash', () => {
    expect(completionContext(board, 'a -bl')).toEqual({ kind: 'relation', query: 'bl', start: 2 })
    expect(completionContext(board, 'a -')).toEqual({ kind: 'relation', query: '', start: 2 })
    expect(completionContext(board, 'a /-bl')).toEqual({ kind: 'relation', query: 'bl', start: 3 })
    expect(completionContext(board, 'a-bl')).toBeNull()
  })

  it('asks for a note after @', () => {
    expect(completionContext(board, 'x -> @max co')).toEqual({ kind: 'note', query: 'max co', start: 5 })
  })

  it('stops after a picked note or a relation', () => {
    expect(completionContext(board, '@raising max_connections limit ')).toBeNull()
    expect(completionContext(board, '@max -> b')).toBeNull()
  })
})

describe('relationOptions', () => {
  const { relationTypes } = createBoard(testContext())

  it('offers both names of each pair and the plain link', () => {
    const names = relationOptions(relationTypes, '').map((o) => o.name)
    expect(names).toContain('improved-by')
    expect(names).toContain('improves')
    expect(names.filter((n) => n === 'contradicts')).toHaveLength(1)
    expect(names.at(-1)).toBe('->')
  })

  it('filters with prefix matches first and offers to define a new name', () => {
    expect(relationOptions(relationTypes, 'bl').map((o) => o.name)).toEqual(['blocked-by', 'blocks', 'bl'])
    expect(relationOptions(relationTypes, 'by').map((o) => o.name)).toContain('improved-by')
    expect(relationOptions(relationTypes, 'depends').at(-1)).toEqual({ define: true, name: 'depends' })
    expect(relationOptions(relationTypes, 'blocks').some((o) => o.define)).toBe(false)
  })

  it('inserts picks into the input', () => {
    const [blocked] = relationOptions(relationTypes, 'bl')
    const input = 'a -bl b'
    expect(applyPick(input, 5, 2, relationInsert(blocked!))).toEqual({ value: 'a -blocked-by> b', cursor: 15 })
    expect(applyPick('a /-bl b', 6, 3, relationInsert(blocked!))).toEqual({ value: 'a /-blocked-by> b', cursor: 16 })
  })
})

describe('plan tokens on TODO: nodes', () => {
  const plan = (input: string) => parseChain(input)[0] as NodeSegment

  it('reads every estimate form', () => {
    for (const [token, minutes] of [
      ['~5m', 5],
      ['~30m', 30],
      ['~1h', 60],
      ['~1h30', 90],
      ['~1h30m', 90],
      ['~1.5h', 90],
      ['~2h05', 125],
      ['~90m', 90],
    ] as const) {
      expect(plan(`TODO: Book tickets ${token}`), token).toMatchObject({ text: 'Book tickets', labels: ['todo'], plan: { estimate: minutes } })
    }
    expect(parseEstimate('1h75')).toBeNull()
    expect(parseEstimate('2')).toBeNull()
  })

  it('reads a start time with : or .', () => {
    expect(plan('TODO: Review PR @11:00').plan).toEqual({ at: 660 })
    expect(plan('TODO: Review PR @9.30').plan).toEqual({ at: 570 })
    expect(plan('TODO: Review PR @0:05').plan).toEqual({ at: 5 })
  })

  it('reads both tokens in either order', () => {
    expect(plan('TODO: Review PR ~20m @11:00')).toMatchObject({ text: 'Review PR', plan: { estimate: 20, at: 660 } })
    expect(plan('todo: Review PR @11:00 ~20m')).toMatchObject({ text: 'Review PR', plan: { estimate: 20, at: 660 } })
  })

  it('reads tokens only at the end of the node', () => {
    expect(plan('TODO: meet @10:30 about ~1h of logs')).toMatchObject({ text: 'meet @10:30 about ~1h of logs' })
    expect(plan('TODO: meet @10:30 about ~1h of logs')).not.toHaveProperty('plan')
    const segs = parseChain('TODO: Write proposal ~30m -> @better logging')
    expect(segs[0]).toMatchObject({ text: 'Write proposal', plan: { estimate: 30 } })
    expect(segs[2]).toMatchObject({ text: 'better logging', ref: true })
    expect(segs[2]).not.toHaveProperty('plan')
  })

  it('turns an existing note into a todo with an estimate', () => {
    expect(plan('TODO: @better logging ~1h')).toMatchObject({ text: 'better logging', ref: true, labels: ['todo'], plan: { estimate: 60 } })
  })

  it('keeps a question label before the tokens', () => {
    expect(plan('TODO: why is it slow? ~15m')).toMatchObject({ text: 'why is it slow', labels: ['question', 'todo'], plan: { estimate: 15 } })
  })

  it('ignores the tokens without TODO:', () => {
    expect(plan('Book tickets ~5m @11:00')).toEqual({ kind: 'node', text: 'Book tickets ~5m @11:00', ref: false, labels: [], start: 0, end: 23 })
    expect(plan('e-mail ~ish')).not.toHaveProperty('plan')
    expect(plan('TODO: e-mail ~ish')).toMatchObject({ text: 'e-mail ~ish' })
    expect(plan('TODO: e-mail ~ish')).not.toHaveProperty('plan')
    expect(plan('/etc/hosts @home')).toMatchObject({ text: '/etc/hosts @home', ref: false })
  })

  it('reads a node that is only a time as text, and any other @ as a reference', () => {
    expect(plan('@10:30')).toMatchObject({ text: '@10:30', ref: false })
    expect(plan('@9.30')).toMatchObject({ text: '@9.30', ref: false })
    expect(plan('@perf')).toMatchObject({ text: 'perf', ref: true })
    expect(plan('@2024 roadmap')).toMatchObject({ text: '2024 roadmap', ref: true })
    expect(parseChain('idea -> @2024 roadmap')[2]).toMatchObject({ text: '2024 roadmap', ref: true })
    expect(plan('TODO: @3D printer ~1h')).toMatchObject({ text: '3D printer', ref: true, labels: ['todo'], plan: { estimate: 60 } })
  })

  it('takes only real times and estimates as tokens', () => {
    expect(plan('TODO: Call @0612345678')).toMatchObject({ text: 'Call @0612345678' })
    expect(plan('TODO: Call @0612345678')).not.toHaveProperty('plan')
    expect(plan('TODO: x ~5')).toMatchObject({ text: 'x ~5' })
    expect(plan('TODO: x ~5')).not.toHaveProperty('plan')
    expect(plan('TODO: x @11')).not.toHaveProperty('plan')
    expect(plan('TODO: x ~5mins')).not.toHaveProperty('plan')
    expect(plan('TODO: Call ~5m @0612345678')).not.toHaveProperty('plan')
  })

  it('allows ? and . after the last token', () => {
    expect(plan('TODO: x ~15m?')).toMatchObject({ text: 'x', labels: ['question', 'todo'], plan: { estimate: 15 } })
    expect(plan('TODO: Call mom @9.30.')).toMatchObject({ text: 'Call mom', labels: ['todo'], plan: { at: 570 } })
    expect(plan('TODO: x ~1h @10:00?')).toMatchObject({ text: 'x', labels: ['question', 'todo'], plan: { estimate: 60, at: 600 } })
    expect(plan('TODO: Done.')).toMatchObject({ text: 'Done.', labels: ['todo'] })
    expect(plan('TODO: wait ~5.')).toMatchObject({ text: 'wait ~5.' })
  })

  it('reports times that are not on a clock and broken estimates', () => {
    expect(plan('TODO: x @25:00').plan).toEqual({ error: 'There is no 25:00 on a clock.' })
    expect(plan('TODO: x @10:75').plan?.error).toBe('There is no 10:75 on a clock.')
    expect(plan('TODO: x ~1h75').plan?.error).toMatch(/not an estimate/)
    expect(plan('TODO: x ~0m').plan?.error).toMatch(/at least a minute/)
    expect(plan('TODO: x ~25h').plan?.error).toMatch(/24h at most/)
    expect(plan('TODO: x ~5m ~10m').plan?.error).toMatch(/one estimate/)
    expect(plan('TODO: x @9:00 @10:00').plan?.error).toMatch(/one start time/)
  })
})

describe('the note editor’s estimate field', () => {
  it('reads an estimate with the bar’s limits', () => {
    expect(readEstimateField('')).toBeUndefined()
    expect(readEstimateField('  ')).toBeUndefined()
    expect(readEstimateField('1h30')).toBe(90)
    expect(readEstimateField(' ~45m ')).toBe(45)
    expect(readEstimateField('24h')).toBe(1440)
    expect(readEstimateField('25h')).toBe('An estimate fits in a day: 24h at most.')
    expect(readEstimateField('0m')).toBe('An estimate is at least a minute.')
    expect(readEstimateField('soon')).toMatch(/not an estimate/)
  })
})

describe('resolveChain with plan tokens', () => {
  const board = boardWith('better logging')

  it('puts the estimate on the plan for new and existing notes', () => {
    expect(resolveChain(board, 'TODO: Review PR ~20m @11:00').plan?.nodes).toEqual([{ kind: 'new', text: 'Review PR', labels: ['todo'], estimate: 20 }])
    expect(resolveChain(board, 'TODO: @better ~1h').plan?.nodes).toEqual([{ kind: 'existing', id: board.notes[0]!.id, labels: ['todo'], estimate: 60 }])
    expect(resolveChain(board, 'TODO: Call dentist').plan?.nodes).toEqual([{ kind: 'new', text: 'Call dentist', labels: ['todo'] }])
  })

  it('blocks the chain on a bad token or a todo with no words', () => {
    const r = resolveChain(board, 'TODO: x @25:00')
    expect(r.errors).toEqual(['There is no 25:00 on a clock.'])
    expect(r.plan).toBeNull()
    expect(resolveChain(board, 'TODO: ~20m').errors).toEqual(['A todo needs a few words before its ~estimate or @time.'])
  })

  it('keeps notes that only look like tokens', () => {
    expect(resolveChain(board, 'e-mail ~ish').plan?.nodes).toEqual([{ kind: 'new', text: 'e-mail ~ish', labels: [] }])
    expect(resolveChain(board, '/etc/hosts').plan?.nodes).toEqual([{ kind: 'new', text: '/etc/hosts', labels: [] }])
  })
})

describe('completion after @ and a digit', () => {
  it('suggests no notes for a time', () => {
    const board = boardWith('10 things')
    expect(completionContext(board, 'TODO: x @10:')).toBeNull()
    expect(completionContext(board, 'TODO: x @9.3')).toBeNull()
    expect(completionContext(board, 'TODO: x @b')).toMatchObject({ kind: 'note', query: 'b' })
  })

  it('still suggests notes that start with a digit', () => {
    const board = boardWith('2024 roadmap', '3D printer')
    expect(completionContext(board, 'TODO: x @1')).toMatchObject({ kind: 'note', query: '1' })
    expect(completionContext(board, 'idea -> @2024 ro')).toMatchObject({ kind: 'note', query: '2024 ro' })
    expect(completionContext(board, 'TODO: @3D')).toMatchObject({ kind: 'note', query: '3D' })
  })
})
