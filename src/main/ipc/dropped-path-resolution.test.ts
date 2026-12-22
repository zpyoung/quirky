import { describe, expect, it } from 'vitest'
import { resolveLocalDroppedPathsForAgent } from './dropped-path-resolution'

describe('resolveLocalDroppedPathsForAgent', () => {
  it('leaves dropped paths unchanged for local worktrees', () => {
    const paths = ['/Users/alice/Desktop/notes.txt']

    expect(resolveLocalDroppedPathsForAgent(paths)).toBe(paths)
  })
})
