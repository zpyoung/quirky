import { describe, expect, it } from 'vitest'
import { scopeNarrowsOrEquals } from './avatar-rule-confirmation'

describe('scopeNarrowsOrEquals with bot scopes', () => {
  it('refuses rewriting a bot rule as the workstream scope an older client reads it as', () => {
    expect(
      scopeNarrowsOrEquals(
        { kind: 'bot', id: 'bot_shepherd' },
        { kind: 'workstream', id: 'bot_shepherd' }
      )
    ).toBe(false)
    expect(
      scopeNarrowsOrEquals({ kind: 'bot', id: 'bot_shepherd' }, { kind: 'bot', id: 'bot_shepherd' })
    ).toBe(true)
  })

  it('keeps workspace narrowing as it was', () => {
    expect(scopeNarrowsOrEquals({ kind: 'global', id: null }, { kind: 'repo', id: 'repo_1' })).toBe(
      true
    )
    expect(
      scopeNarrowsOrEquals({ kind: 'global', id: null }, { kind: 'bot', id: 'bot_shepherd' })
    ).toBe(false)
  })
})
