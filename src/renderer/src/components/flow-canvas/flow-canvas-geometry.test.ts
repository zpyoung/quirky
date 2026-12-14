import type React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { handleInteractiveKeyDown, pillWidth, truncateLabel } from './flow-canvas-geometry'

describe('flow-canvas-geometry', () => {
  it('truncates labels longer than the limit with an ellipsis inside the limit', () => {
    expect(truncateLabel('short', 18)).toBe('short')
    expect(truncateLabel('a-very-long-stage-name', 10)).toBe('a-very-lo…')
  })

  it('grows the pill with the label and never goes below the minimum width', () => {
    expect(pillWidth('No')).toBe(32)
    expect(pillWidth('Yes · handoff approval')).toBeGreaterThan(pillWidth('Yes'))
  })

  it('activates on Enter and Space only, swallowing the event', () => {
    const action = vi.fn()
    const press = (key: string): { preventDefault: () => void; stopPropagation: () => void } => {
      const event = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() }
      // SAFETY: the handler reads only key, preventDefault and stopPropagation.
      handleInteractiveKeyDown(event as unknown as React.KeyboardEvent, action)
      return event
    }
    const enter = press('Enter')
    press(' ')
    press('Tab')
    expect(action).toHaveBeenCalledTimes(2)
    expect(enter.preventDefault).toHaveBeenCalled()
    expect(enter.stopPropagation).toHaveBeenCalled()
  })
})
