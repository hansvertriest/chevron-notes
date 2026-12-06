import { describe, expect, it } from 'vitest'
import { nextTick, shallowRef } from 'vue'
import { onDateChange } from './useClock'

describe('onDateChange', () => {
  it('fires once per new local date, not on every tick', async () => {
    const now = shallowRef(new Date(2026, 11, 5, 23, 59))
    const seen: string[] = []
    const stop = onDateChange(now, (d) => seen.push(d))
    now.value = new Date(2026, 11, 5, 23, 59, 30)
    await nextTick()
    expect(seen).toEqual([])
    now.value = new Date(2026, 11, 6, 0, 0, 10)
    await nextTick()
    now.value = new Date(2026, 11, 6, 0, 0, 40)
    await nextTick()
    expect(seen).toEqual(['2026-12-06'])
    stop()
  })
})
