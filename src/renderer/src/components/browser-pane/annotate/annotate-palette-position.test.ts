import { describe, expect, it } from 'vitest'
import { movePalette } from './annotate-palette-position'

describe('moving the annotate palette', () => {
  it('keeps the saved horizontal location if the palette fills the pane', () => {
    const moved = movePalette({ x: 0.8, y: 0.2 }, 35, 30, 0, 100)
    expect(moved).toEqual({ x: 0.8, y: 0.5 })
    expect(movePalette(moved, -30, 0, 100, 100)).toEqual({ x: 0.5, y: 0.5 })
  })

  it('clamps a diagonal drag at the pane edges', () => {
    expect(movePalette({ x: 0.5, y: 0.5 }, -120, 250, 200, 200)).toEqual({ x: 0, y: 1 })
  })
})
