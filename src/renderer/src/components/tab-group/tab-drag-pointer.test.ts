import { describe, expect, it } from 'vitest'
import { getDragPointer } from './tab-drag-pointer'

describe('getDragPointer', () => {
  it('uses the activator client coordinates plus drag delta', () => {
    expect(
      getDragPointer({
        activatorEvent: Object.assign(new Event('pointerdown'), { clientX: 100, clientY: 40 }),
        delta: { x: 250, y: 10 },
        active: { rect: { current: { initial: null } } }
      })
    ).toEqual({ x: 350, y: 50 })
  })
})
