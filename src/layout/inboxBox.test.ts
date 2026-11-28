import { describe, expect, it } from 'vitest'
import { INBOX_BOX, layoutInbox } from './inboxBox'

const s = { width: 100, height: 40 }
const sizes = { a: s, b: s, c: s, d: s, e: s, f: s }

describe('layoutInbox', () => {
  it('is nothing when the inbox is empty', () => {
    expect(layoutInbox([], sizes, null)).toBeNull()
  })

  it('sits below the graph, lined up with its left edge, with every note inside the box', () => {
    const graph = { minX: -50, minY: 0, maxX: 950, maxY: 300 }
    const l = layoutInbox(['a', 'b', 'c'], sizes, graph)!
    expect(l.box.minX).toBe(-50)
    expect(l.box.minY).toBeGreaterThan(graph.maxY)
    expect(l.box.maxX).toBe(950)
    for (const p of Object.values(l.positions)) {
      expect(p.x - 50).toBeGreaterThanOrEqual(l.box.minX + INBOX_BOX.padding)
      expect(p.x + 50).toBeLessThanOrEqual(l.box.maxX - INBOX_BOX.padding)
      expect(p.y - 20).toBeGreaterThanOrEqual(l.box.minY + INBOX_BOX.heading)
      expect(p.y + 20).toBeLessThanOrEqual(l.box.maxY)
    }
  })

  it('wraps into rows that fit the box', () => {
    // minWidth 600 minus padding leaves room for four 100-wide notes with gaps.
    const l = layoutInbox(['a', 'b', 'c', 'd', 'e', 'f'], sizes, null)!
    const rows = new Set(Object.values(l.positions).map((p) => p.y))
    expect(rows.size).toBe(2)
    expect(l.positions.e!.x).toBe(l.positions.a!.x)
  })
})
