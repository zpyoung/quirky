import { describe, expect, it } from 'vitest'
import { isNeedsYouViewEmpty } from './NeedsYouEmptyState'

describe('isNeedsYouViewEmpty', () => {
  it('is empty only when no worktree and no folder workspace needs attention', () => {
    expect(isNeedsYouViewEmpty(0, 0)).toBe(true)
    expect(isNeedsYouViewEmpty(0, 1)).toBe(false)
    expect(isNeedsYouViewEmpty(2, 0)).toBe(false)
  })
})
