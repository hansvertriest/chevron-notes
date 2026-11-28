import { DEFAULT_LAYOUT, type LayoutOptions, type Point } from './clusterTree'
import type { Bounds } from './geometry'
import { INBOX_BOX } from './inboxBox'

/**
 * The home page's TODO section on the Inbox board: one group per board, each
 * a heading and a grid of same-size cards. Cards have a fixed size (their
 * text is clamped) so the section can be laid out without measuring, and the
 * unsorted notes' box can go below it.
 */

export const TODO_SECTION = {
  card: { width: 200, height: 92 },
  gap: 12,
  /** The section's own heading. */
  heading: 34,
  /** Each board's heading above its cards. */
  groupHeading: 28,
  groupGap: 16,
  /** Height of the "nothing to do" line when there are no TODOs. */
  empty: 24,
}

export interface TodoSectionLayout {
  box: Bounds
  /** Per group, in the given order: where its heading starts and each card's top-left corner. */
  groups: { id: string; heading: Point; cards: Point[] }[]
}

export function layoutTodoSection(
  groups: readonly { id: string; count: number }[],
  above: Bounds | null,
  options: LayoutOptions = DEFAULT_LAYOUT,
): TodoSectionLayout {
  const { card, gap, heading, groupHeading, groupGap, empty } = TODO_SECTION
  const { padding, minWidth } = INBOX_BOX
  const left = above ? above.minX : -minWidth / 2
  const top = above ? above.maxY + options.clusterGap : 0
  const width = Math.min(Math.max(above ? above.maxX - above.minX : 0, minWidth), options.maxRowWidth)
  const inner = width - 2 * padding
  const perRow = Math.max(1, Math.floor((inner + gap) / (card.width + gap)))

  let y = top + padding + heading
  const out = groups.map((g, i) => {
    if (i > 0) y += groupGap
    const head = { x: left + padding, y }
    y += groupHeading
    const cards = Array.from({ length: g.count }, (_, k) => ({
      x: left + padding + (k % perRow) * (card.width + gap),
      y: y + Math.floor(k / perRow) * (card.height + gap),
    }))
    const rows = Math.ceil(g.count / perRow)
    y += rows * card.height + Math.max(0, rows - 1) * gap
    return { id: g.id, heading: head, cards }
  })
  if (!groups.length) y += empty
  return { box: { minX: left, minY: top, maxX: left + width, maxY: y + padding }, groups: out }
}
