import { ref, type Ref } from 'vue'
import type { Point } from '../../layout'
import type { CameraControls } from './useCamera'

/**
 * Pan and zoom by pointer, for mouse, pen and touch alike:
 *
 * - one pointer drags the canvas, starting anywhere, on notes too, except
 *   that dragging a note that `notes.movable` allows moves that note: right
 *   away with a mouse or pen, after holding it a moment with touch;
 * - two pointers pinch: zoom around their midpoint and follow it;
 * - the wheel (and a trackpad pinch) zooms around the cursor.
 *
 * A drag only starts after the pointer moves a few pixels, so a tap on a
 * note still opens it; the click that ends a real drag is swallowed.
 */

const DRAG_THRESHOLD = 6
const HOLD_MS = 350

/** Moving a note by dragging it. Points are relative to the frame. */
export interface NoteMoves {
  movable(id: string): boolean
  move(id: string, at: Point): void
  drop(id: string): void
  cancel(): void
}

export interface PinchStep {
  /** Zoom factor since the last step. */
  factor: number
  /** Midpoint now, around which to zoom. */
  mid: Point
  /** How far the midpoint moved. */
  pan: Point
}

export function pinchStep(before: [Point, Point], after: [Point, Point]): PinchStep {
  const dist = ([a, b]: [Point, Point]) => Math.hypot(b.x - a.x, b.y - a.y)
  const mid = ([a, b]: [Point, Point]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const m0 = mid(before)
  const m1 = mid(after)
  const d0 = dist(before)
  return { factor: d0 > 0 ? dist(after) / d0 : 1, mid: m1, pan: { x: m1.x - m0.x, y: m1.y - m0.y } }
}

export function useCanvasGestures(
  frame: Ref<HTMLElement | undefined>,
  cam: CameraControls,
  onBackgroundDown: () => void,
  notes: NoteMoves,
) {
  const pointers = new Map<number, Point>()
  const dragging = ref(false)
  let start: Point | null = null
  let swallowClick = false
  /** The note under the pointer that may move; `armed` once dragging moves it, `lifted` once it has. */
  let held: { id: string; armed: boolean; lifted: boolean } | null = null
  let holdTimer: number | undefined

  function letGo() {
    window.clearTimeout(holdTimer)
    if (held?.lifted) notes.cancel()
    held = null
  }

  /** Capturing can fail when the pointer is already gone; panning works without it. */
  const capture = (id: number) => {
    try {
      frame.value?.setPointerCapture(id)
    } catch {
      /* ignore */
    }
  }

  const local = (e: PointerEvent | WheelEvent): Point => {
    const r = frame.value!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const t = e.target as Element
    // Popovers and other overlays inside the frame handle their own pointers.
    if (t.closest('input, select, textarea, button')) return
    if (!t.closest('.note, .label') && !t.classList.contains('hit')) onBackgroundDown()
    pointers.set(e.pointerId, local(e))
    if (pointers.size === 1) {
      start = local(e)
      swallowClick = false
      const id = t.closest<HTMLElement>('.note')?.dataset.note
      held = id && notes.movable(id) ? { id, armed: e.pointerType !== 'touch', lifted: false } : null
      if (held && !held.armed) {
        const pointerId = e.pointerId
        holdTimer = window.setTimeout(() => {
          if (!held || !start) return
          held = { ...held, armed: true, lifted: true }
          swallowClick = true
          capture(pointerId)
          navigator.vibrate?.(10)
          notes.move(held.id, start)
        }, HOLD_MS)
      }
    } else {
      // A second finger: it's a pinch now, whatever the first one was on.
      letGo()
      dragging.value = true
      swallowClick = true
      for (const id of pointers.keys()) capture(id)
    }
  }

  function onPointerMove(e: PointerEvent) {
    const prev = pointers.get(e.pointerId)
    if (!prev) return
    const now = local(e)

    if (pointers.size >= 2) {
      const [a, b] = [...pointers.keys()]
      const other = pointers.get(a === e.pointerId ? b! : a!)!
      const step = pinchStep([prev, other], [now, other])
      pointers.set(e.pointerId, now)
      cam.panBy(step.pan.x, step.pan.y)
      cam.zoomAt(step.mid.x, step.mid.y, step.factor)
      return
    }

    if (held?.armed) {
      if (!held.lifted && start && Math.hypot(now.x - start.x, now.y - start.y) < DRAG_THRESHOLD) return
      if (!held.lifted) capture(e.pointerId)
      held.lifted = true
      swallowClick = true
      pointers.set(e.pointerId, now)
      return notes.move(held.id, now)
    }

    if (!dragging.value) {
      if (!start || Math.hypot(now.x - start.x, now.y - start.y) < DRAG_THRESHOLD) return
      letGo()
      dragging.value = true
      swallowClick = true
      capture(e.pointerId)
    }
    pointers.set(e.pointerId, now)
    cam.panBy(now.x - prev.x, now.y - prev.y)
  }

  function onPointerUp(e: PointerEvent) {
    pointers.delete(e.pointerId)
    if (held?.lifted && e.type === 'pointerup') {
      notes.drop(held.id)
      held = null
    }
    letGo()
    if (pointers.size === 1) {
      // One finger left after a pinch: carry on panning from where it is.
      start = [...pointers.values()][0]!
      return
    }
    if (pointers.size === 0) {
      dragging.value = false
      start = null
    }
  }

  /** In the capture phase: a drag that ended on a note must not open it. */
  function onClickCapture(e: MouseEvent) {
    if (!swallowClick) return
    swallowClick = false
    e.stopPropagation()
    e.preventDefault()
  }

  function onWheel(e: WheelEvent) {
    const p = local(e)
    // Trackpad pinch arrives as a wheel event with ctrlKey and small deltas.
    const speed = e.ctrlKey ? 0.01 : 0.0015
    cam.zoomAt(p.x, p.y, Math.exp(-e.deltaY * speed))
  }

  return { dragging, onPointerDown, onPointerMove, onPointerUp, onClickCapture, onWheel }
}
