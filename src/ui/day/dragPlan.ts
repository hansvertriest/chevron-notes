import { DAY_MINUTES, MIN_BLOCK_MINUTES, SNAP_MINUTES, type Block } from '../../domain'

/**
 * The maths of the timeline: where a minute is drawn, which minute a pointer
 * is over, where a dragged block lands and how blocks that overlap share the
 * width. No DOM, so it is tested on its own.
 */

/** The minutes the timeline shows, `start` up to `end`. */
export interface TimeRange {
  start: number
  end: number
}

/** 07:00–20:00. */
export const DEFAULT_RANGE: TimeRange = { start: 7 * 60, end: 20 * 60 }

/** The default range, grown to whole hours to fit every block. */
export function timelineRange(blocks: readonly Block[], base: TimeRange = DEFAULT_RANGE): TimeRange {
  let { start, end } = base
  for (const b of blocks) {
    start = Math.min(start, Math.floor(b.start / 60) * 60)
    end = Math.max(end, Math.ceil((b.start + b.minutes) / 60) * 60)
  }
  return { start: Math.max(0, start), end: Math.min(DAY_MINUTES, end) }
}

export const minuteToY = (minute: number, range: TimeRange, pxPerMinute: number) => (minute - range.start) * pxPerMinute

export const yToMinute = (y: number, range: TimeRange, pxPerMinute: number) => range.start + y / pxPerMinute

export const snapMinute = (minute: number) => Math.round(minute / SNAP_MINUTES) * SNAP_MINUTES

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))

/**
 * Where a dragged block starts: the pointer's minute less where the block was
 * grabbed, on the grid and inside the range. Grabbing a card halfway into its
 * first slot makes a drop land in the slot under the pointer.
 */
export function dropStart(pointerMinute: number, grabMinutes: number, length: number, range: TimeRange): number {
  const latest = Math.floor((range.end - Math.min(length, range.end - range.start)) / SNAP_MINUTES) * SNAP_MINUTES
  return clamp(snapMinute(pointerMinute - grabMinutes), range.start, latest)
}

/** The length of a block whose bottom edge is dragged to the pointer: the end snaps to the grid. */
export function resizeLength(pointerMinute: number, start: number, range: TimeRange): number {
  const end = clamp(snapMinute(pointerMinute), start + MIN_BLOCK_MINUTES, Math.max(range.end, start + MIN_BLOCK_MINUTES))
  return end - start
}

export interface Lane {
  /** Which column the block takes, from 0. */
  lane: number
  /** How many columns its group of overlapping blocks needs. */
  lanes: number
}

/**
 * Side by side for overlapping blocks: each block takes the first column free
 * at its start, and every block in a group that overlaps (directly or through
 * others) gets that group's column count.
 */
export function lanes<T extends { id: string; block: Block }>(items: readonly T[]): Map<string, Lane> {
  const sorted = [...items].sort((a, b) => a.block.start - b.block.start || b.block.minutes - a.block.minutes)
  const out = new Map<string, Lane>()
  let group: string[] = []
  let columnEnds: number[] = []
  let groupEnd = -1
  const close = () => {
    for (const id of group) out.get(id)!.lanes = columnEnds.length
    group = []
    columnEnds = []
  }
  for (const it of sorted) {
    const { start, minutes } = it.block
    if (start >= groupEnd) close()
    let lane = columnEnds.findIndex((end) => end <= start)
    if (lane === -1) lane = columnEnds.push(0) - 1
    columnEnds[lane] = start + minutes
    groupEnd = Math.max(groupEnd, start + minutes)
    group.push(it.id)
    out.set(it.id, { lane, lanes: 0 })
  }
  close()
  return out
}

/** Half a grid step: grabbing a card here makes `dropStart` pick the slot under the pointer. */
export const SNAP_HALF = SNAP_MINUTES / 2
