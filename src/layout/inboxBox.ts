import { DEFAULT_LAYOUT, type LayoutOptions, type Point, type Size } from './clusterTree'
import type { Bounds } from './geometry'

/**
 * Where a board's inbox goes: its notes in rows, oldest first, inside one
 * box below the graph. The box lines up with the graph's left edge and is
 * about as wide as the graph, so it reads as a section of the same board.
 */

export interface InboxLayout {
  positions: Record<string, Point>
  /** The box around the notes, with room for its heading at the top. */
  box: Bounds
}

export const INBOX_BOX = {
  /** Space between the notes and the box's edge. */
  padding: 20,
  /** Room for the "Inbox · n" heading above the notes. */
  heading: 28,
  gap: 16,
  /** A box never gets narrower than this, so a few notes share a row. */
  minWidth: 600,
}

export function layoutInbox(
  ids: readonly string[],
  sizes: Readonly<Record<string, Size>>,
  graph: Bounds | null,
  options: LayoutOptions = DEFAULT_LAYOUT,
): InboxLayout | null {
  if (!ids.length) return null
  const { padding, heading, gap, minWidth } = INBOX_BOX
  const size = (id: string) => sizes[id] ?? options.defaultSize
  const left = graph ? graph.minX : -minWidth / 2
  const top = graph ? graph.maxY + options.clusterGap : 0
  const inner = Math.min(Math.max(graph ? graph.maxX - graph.minX : 0, minWidth), options.maxRowWidth) - 2 * padding

  const positions: Record<string, Point> = {}
  let x = 0
  let y = 0
  let rowHeight = 0
  let width = 0
  for (const id of ids) {
    const s = size(id)
    if (x > 0 && x + s.width > inner) {
      x = 0
      y += rowHeight + gap
      rowHeight = 0
    }
    positions[id] = { x: left + padding + x + s.width / 2, y: top + heading + padding + y + s.height / 2 }
    x += s.width + gap
    width = Math.max(width, x - gap)
    rowHeight = Math.max(rowHeight, s.height)
  }
  return {
    positions,
    box: {
      minX: left,
      minY: top,
      maxX: left + Math.max(width, inner) + 2 * padding,
      maxY: top + heading + padding + y + rowHeight + padding,
    },
  }
}
