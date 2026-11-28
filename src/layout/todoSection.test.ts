import { describe, expect, it } from 'vitest'
import { INBOX_BOX } from './inboxBox'
import { layoutTodoSection, TODO_SECTION } from './todoSection'

const { card } = TODO_SECTION

describe('layoutTodoSection', () => {
  it('sits below what is above it, as wide as that, at least the minimum width', () => {
    const above = { minX: 0, minY: 0, maxX: 1000, maxY: 200 }
    const l = layoutTodoSection([{ id: 'a', count: 2 }], above)
    expect(l.box.minX).toBe(0)
    expect(l.box.maxX).toBe(1000)
    expect(l.box.minY).toBeGreaterThan(200)
    expect(layoutTodoSection([], null).box.maxX - layoutTodoSection([], null).box.minX).toBe(INBOX_BOX.minWidth)
  })

  it('wraps each group’s cards into rows and stacks the groups', () => {
    // 600 wide, 20 padding: two 200-wide cards per row.
    const l = layoutTodoSection([{ id: 'a', count: 3 }, { id: 'b', count: 1 }], null)
    const [a, b] = l.groups
    expect(a!.cards[1]!.y).toBe(a!.cards[0]!.y)
    expect(a!.cards[2]!.y).toBe(a!.cards[0]!.y + card.height + TODO_SECTION.gap)
    expect(b!.heading.y).toBeGreaterThan(a!.cards[2]!.y + card.height)
    expect(l.box.maxY).toBeGreaterThanOrEqual(b!.cards[0]!.y + card.height)
    for (const g of l.groups) for (const c of g.cards) expect(c.x + card.width).toBeLessThanOrEqual(l.box.maxX)
  })
})
