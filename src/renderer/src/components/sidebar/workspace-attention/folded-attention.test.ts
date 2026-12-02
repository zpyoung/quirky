import { describe, expect, it } from 'vitest'
import type { NeedsYouEntry } from '../../../../../shared/workspace-view/needs-you'
import { summarizeFoldedAttention } from './folded-attention'

const waiting: NeedsYouEntry = { reasons: ['waiting'], errored: false }
const failed: NeedsYouEntry = { reasons: ['waiting'], errored: true }

describe('summarizeFoldedAttention', () => {
  it('stays neutral when nothing hidden needs you', () => {
    expect(summarizeFoldedAttention(['a', 'b'], new Map([['c', waiting]]))).toEqual({
      count: 0,
      tone: null
    })
  })

  it('turns amber when a hidden worktree waits on you', () => {
    expect(summarizeFoldedAttention(['a', 'b'], new Map([['a', waiting]]))).toEqual({
      count: 1,
      tone: 'amber'
    })
  })

  it('turns red once a hidden worktree has an agent that failed', () => {
    const set = new Map([
      ['a', waiting],
      ['b', failed]
    ])
    expect(summarizeFoldedAttention(['a', 'b'], set)).toEqual({ count: 2, tone: 'red' })
  })
})
