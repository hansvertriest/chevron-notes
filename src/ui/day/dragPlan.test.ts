import { describe, expect, it } from 'vitest'
import { addItem, createDay, moveBlock, planBlock, resizeBlock } from '../../domain'
import { testContext } from '../../domain/testing'
import { DEFAULT_RANGE, dropStart, lanes, minuteToY, resizeLength, snapMinute, timelineRange, yToMinute } from './dragPlan'

const R = DEFAULT_RANGE

describe('dragPlan', () => {
  it('turns pixels into minutes and back', () => {
    expect(minuteToY(8 * 60, R, 1.5)).toBe(90)
    expect(yToMinute(90, R, 1.5)).toBe(8 * 60)
    expect(yToMinute(0, { start: 360, end: 1200 }, 2)).toBe(360)
  })

  it('snaps to 15 minutes', () => {
    expect([snapMinute(637), snapMinute(638), snapMinute(652)]).toEqual([630, 645, 645])
  })

  it('drops a card into the slot under the pointer', () => {
    // A card grabbed halfway into its first slot.
    expect(dropStart(637, 7.5, 30, R)).toBe(630)
    expect(dropStart(644, 7.5, 30, R)).toBe(630)
    expect(dropStart(646, 7.5, 30, R)).toBe(645)
  })

  it('moves a block by where it was grabbed', () => {
    // Grabbed 20 minutes into the block; pointer at 11:22 puts its top near 11:02.
    expect(dropStart(682, 20, 30, R)).toBe(660)
  })

  it('keeps a dropped block inside the range', () => {
    expect(dropStart(100, 0, 30, R)).toBe(R.start)
    expect(dropStart(1300, 0, 30, R)).toBe(R.end - 30)
    expect(dropStart(1300, 0, 20, R)).toBe(R.end - 30) // on the grid
    expect(dropStart(1300, 0, 2000, R)).toBe(R.start)
  })

  it('resizes to the snapped end, at least 15 minutes, at most the range end', () => {
    expect(resizeLength(11 * 60 + 8, 600, R)).toBe(75)
    expect(resizeLength(590, 600, R)).toBe(15)
    expect(resizeLength(1500, 1140, R)).toBe(60)
  })

  it('grows the range to whole hours around every block', () => {
    expect(timelineRange([])).toEqual(R)
    expect(timelineRange([{ start: 6 * 60 + 30, minutes: 30 }, { start: 20 * 60, minutes: 20 }])).toEqual({
      start: 6 * 60,
      end: 21 * 60,
    })
    expect(timelineRange([{ start: 23 * 60 + 30, minutes: 30 }]).end).toBe(24 * 60)
  })

  it('puts overlapping blocks side by side', () => {
    const b = (id: string, start: number, minutes: number) => ({ id, block: { start, minutes } })
    const l = lanes([b('a', 600, 60), b('b', 615, 30), b('c', 650, 30), b('d', 720, 30), b('e', 630, 15)])
    expect(Object.fromEntries(l)).toEqual({
      a: { lane: 0, lanes: 3 },
      b: { lane: 1, lanes: 3 },
      e: { lane: 2, lanes: 3 },
      c: { lane: 1, lanes: 3 },
      d: { lane: 0, lanes: 1 },
    })
    // Touching is not overlapping.
    expect(Object.fromEntries(lanes([b('x', 600, 30), b('y', 630, 30)]))).toEqual({
      x: { lane: 0, lanes: 1 },
      y: { lane: 0, lanes: 1 },
    })
  })

  it('snaps a dragged or resized block to the grid, while a typed start stays as given', () => {
    const ctx = testContext()
    let plan = addItem(createDay('2026-12-05'), { boardId: 'b', noteId: 'n' }, 'Write', ctx)
    const id = plan.items[0]!.id
    plan = planBlock(plan, id, 11 * 60 + 10, 20)
    expect(plan.items[0]!.block).toEqual({ start: 11 * 60 + 10, minutes: 20 })
    // Dragged with its top near 11:22: it lands on 11:15 and keeps its length.
    plan = moveBlock(plan, id, dropStart(11 * 60 + 22, 0, 20, R))
    expect(plan.items[0]!.block).toEqual({ start: 11 * 60 + 15, minutes: 20 })
    // Its bottom edge dragged to 11:50: the end snaps to 11:45.
    plan = resizeBlock(plan, id, resizeLength(11 * 60 + 50, 11 * 60 + 15, R))
    expect(plan.items[0]!.block).toEqual({ start: 11 * 60 + 15, minutes: 30 })
  })
})
