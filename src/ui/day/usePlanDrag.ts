import { inject, onBeforeUnmount, onMounted, reactive, type InjectionKey, type Ref } from 'vue'
import type { TodoRef } from '../../domain'
import { dropStart, resizeLength, SNAP_HALF, type TimeRange } from './dragPlan'

/**
 * Dragging in the Day view with Pointer Events, the same for mouse, pen and
 * touch (HTML5 drag and drop doesn't work on iPad Safari).
 *
 * A mouse drag starts once the pointer moves a few pixels, so clicks still
 * work. A finger has to rest on a card for a moment first; moving sooner
 * scrolls the list as usual. Once a drag runs, the page doesn't scroll.
 *
 * The timeline and the backlog register themselves as drop zones; the drag
 * works out the target under the pointer and calls `onDrop` on release.
 */

export type DragPayload =
  /** A todo from the backlog or today's unplanned list. */
  | { kind: 'todo'; ref: TodoRef; text: string; minutes: number }
  /** A planned block, grabbed `grabMinutes` below its top. */
  | { kind: 'move'; itemId: string; text: string; minutes: number; grabMinutes: number }
  /** A planned block's bottom edge. */
  | { kind: 'resize'; itemId: string; start: number }

export type DropTarget = { kind: 'timeline'; start: number; minutes: number } | { kind: 'backlog' } | null

export interface TimelineZone {
  /** The scrolling element, for hit tests and scrolling near its edges. */
  el: HTMLElement
  range: () => TimeRange
  minuteAt: (clientY: number) => number
}

const MOUSE_SLOP = 4
const TOUCH_SLOP = 8
const HOLD_MS = 280
const EDGE = 48

export function createPlanDrag(onDrop: (payload: DragPayload, target: NonNullable<DropTarget>) => void) {
  const state = reactive({
    payload: null as DragPayload | null,
    x: 0,
    y: 0,
    target: null as DropTarget,
  })
  let timeline: TimelineZone | null = null
  let backlog: HTMLElement | null = null
  let pending: { payload: DragPayload; e: PointerEvent; holdTimer: number } | null = null
  let frame = 0

  const inside = (el: HTMLElement | null, x: number, y: number) => {
    if (!el || !el.offsetParent) return false
    const r = el.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }

  function targetAt(p: DragPayload, x: number, y: number): DropTarget {
    if (!timeline) return null
    const range = timeline.range()
    if (p.kind === 'resize') return { kind: 'timeline', start: p.start, minutes: resizeLength(timeline.minuteAt(y), p.start, range) }
    if (inside(backlog, x, y)) return p.kind === 'move' ? { kind: 'backlog' } : null
    if (!inside(timeline.el, x, y)) return null
    const grab = p.kind === 'move' ? p.grabMinutes : SNAP_HALF
    return { kind: 'timeline', start: dropStart(timeline.minuteAt(y), grab, p.minutes, range), minutes: p.minutes }
  }

  function update() {
    if (state.payload) state.target = targetAt(state.payload, state.x, state.y)
  }

  /** Scrolls the timeline while the pointer rests near its top or bottom edge. */
  function autoScroll() {
    frame = 0
    if (!state.payload || !timeline) return
    const r = timeline.el.getBoundingClientRect()
    const inX = state.x >= r.left && state.x <= r.right
    const dy = !inX ? 0 : state.y < r.top + EDGE ? -1 : state.y > r.bottom - EDGE ? 1 : 0
    if (dy) {
      timeline.el.scrollTop += dy * 8
      update()
    }
    frame = requestAnimationFrame(autoScroll)
  }

  /**
   * Stops the page from scrolling under a running touch drag. iPad Safari
   * decides whether a touch may scroll when it starts, so this is registered
   * (not passive) on the view once, at mount, not when a drag begins.
   */
  const noScroll = (e: TouchEvent) => {
    if (state.payload) e.preventDefault()
  }

  function activate() {
    if (!pending) return
    clearTimeout(pending.holdTimer)
    state.payload = pending.payload
    state.x = pending.e.clientX
    state.y = pending.e.clientY
    pending = null
    update()
    frame = requestAnimationFrame(autoScroll)
  }

  function onMove(e: PointerEvent) {
    if (pending && !state.payload) {
      const moved = Math.hypot(e.clientX - pending.e.clientX, e.clientY - pending.e.clientY)
      if (pending.e.pointerType === 'mouse') {
        if (moved > MOUSE_SLOP) activate()
      } else if (moved > TOUCH_SLOP) {
        // Moved before the hold: it's a scroll, not a drag.
        return end()
      }
    }
    if (!state.payload) return
    state.x = e.clientX
    state.y = e.clientY
    update()
  }

  function onUp(e: PointerEvent) {
    const p = state.payload
    if (p) {
      state.x = e.clientX
      state.y = e.clientY
      update()
      const t = state.target
      // The click that follows a drag isn't a click on whatever is under it.
      window.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
      end()
      if (t) onDrop(p, t)
      return
    }
    end()
  }

  const swallow = (e: Event) => {
    e.stopPropagation()
    e.preventDefault()
  }

  function end() {
    if (pending) clearTimeout(pending.holdTimer)
    pending = null
    state.payload = null
    state.target = null
    cancelAnimationFrame(frame)
    frame = 0
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
  }

  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && end()

  /**
   * Starts watching a press that may become a drag. `immediate` skips the
   * slop and the hold, for handles that do nothing else (the resize edge).
   */
  function begin(e: PointerEvent, payload: DragPayload, immediate = false) {
    if (e.button !== 0 || state.payload) return
    end()
    pending = { payload, e, holdTimer: 0 }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', end)
    window.addEventListener('keydown', onKey)
    if (immediate) {
      e.preventDefault()
      activate()
    } else if (e.pointerType !== 'mouse') {
      pending.holdTimer = window.setTimeout(activate, HOLD_MS)
    }
  }

  return {
    state,
    begin,
    cancel: end,
    noScroll,
    setTimeline(zone: TimelineZone | null) {
      timeline = zone
    },
    setBacklog(el: HTMLElement | null) {
      backlog = el
    },
    /** Whether a drag of this block is running, so the timeline draws it at the target. */
    isDragging: (itemId: string) =>
      !!state.payload && state.payload.kind !== 'todo' && state.payload.itemId === itemId,
  }
}

export type PlanDrag = ReturnType<typeof createPlanDrag>

export const PLAN_DRAG: InjectionKey<PlanDrag> = Symbol('planDrag')

export function usePlanDrag(): PlanDrag {
  const drag = inject(PLAN_DRAG)
  if (!drag) throw new Error('No plan drag provided')
  return drag
}

/**
 * Hooks the drag up to the view's root element: its touchmove guard is
 * registered once at mount, and a drag left running ends when the view goes.
 */
export function useDragHost(drag: PlanDrag, root: Readonly<Ref<HTMLElement | null>>) {
  let el: HTMLElement | null = null
  onMounted(() => {
    el = root.value
    el?.addEventListener('touchmove', drag.noScroll, { passive: false })
  })
  onBeforeUnmount(() => {
    el?.removeEventListener('touchmove', drag.noScroll)
    drag.cancel()
  })
}
