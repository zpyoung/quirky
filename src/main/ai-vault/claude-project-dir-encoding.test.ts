import { describe, expect, it } from 'vitest'
import {
  encodeClaudeProjectPath,
  encodeClaudeProjectPaths,
  isClaudeProjectDirInScope
} from './claude-project-dir-encoding'

describe('encodeClaudeProjectPath', () => {
  it('emits one dash per non-alphanumeric character rather than per run', () => {
    // The distinction is the whole contract: collapsing runs stops matching real bucket names.
    expect(encodeClaudeProjectPath('/Users/ada/quirky/workspaces')).toBe(
      '-Users-ada-quirky-workspaces'
    )
    expect(encodeClaudeProjectPath('/Users/ada/.quirky/worktrees')).toBe(
      '-Users-ada--quirky-worktrees'
    )
  })

  it('drops trailing separators but keeps a bare root', () => {
    expect(encodeClaudeProjectPath('/Users/ada/quirky/')).toBe('-Users-ada-quirky')
    expect(encodeClaudeProjectPath('/')).toBe('-')
  })

  it('offers the NFC spelling alongside the raw one', () => {
    const nfd = '/Users/ada/cafe\u0301'
    expect(encodeClaudeProjectPaths(nfd)).toEqual([
      encodeClaudeProjectPath(nfd),
      encodeClaudeProjectPath(nfd.normalize('NFC'))
    ])
    expect(encodeClaudeProjectPaths('/Users/ada/cafe')).toEqual(['-Users-ada-cafe'])
  })
})

describe('isClaudeProjectDirInScope', () => {
  it('accepts the prefix itself and its dash-delimited descendants', () => {
    expect(isClaudeProjectDirInScope('-w-quirky', ['-w-quirky'])).toBe(true)
    expect(isClaudeProjectDirInScope('-w-quirky-nautilus', ['-w-quirky'])).toBe(true)
  })

  it('rejects a sibling that merely starts with the prefix', () => {
    // Without the boundary, "quirky" would absorb every workspace under "quirkydyne".
    expect(isClaudeProjectDirInScope('-w-quirkydyne-nautilus', ['-w-quirky'])).toBe(false)
  })
})
