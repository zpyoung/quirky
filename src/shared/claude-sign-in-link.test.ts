import { describe, expect, it } from 'vitest'
import { canCopyClaudeSignInLink } from './claude-sign-in-link'

describe('canCopyClaudeSignInLink', () => {
  it('is offered on a POSIX host sign-in', () => {
    expect(canCopyClaudeSignInLink(false)).toBe(true)
  })
})
