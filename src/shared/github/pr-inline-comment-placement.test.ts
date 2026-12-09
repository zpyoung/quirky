import { describe, expect, it } from 'vitest'
import type { PRComment } from './comment-types'
import { getPRInlineCommentPlacement } from './pr-inline-comment-placement'

function comment(overrides: Partial<PRComment>): PRComment {
  return {
    id: 1,
    author: 'alice',
    authorAvatarUrl: '',
    body: 'note',
    createdAt: '',
    url: '',
    path: 'src/a.ts',
    line: 12,
    ...overrides
  }
}

describe('getPRInlineCommentPlacement', () => {
  it('places RIGHT and unsided threads on the new-file line', () => {
    expect(getPRInlineCommentPlacement(comment({ side: 'RIGHT', startLine: 10 }))).toEqual({
      path: 'src/a.ts',
      line: 12,
      startLine: 10
    })
    expect(getPRInlineCommentPlacement(comment({}))).toMatchObject({ line: 12 })
  })

  it('keeps LEFT, outdated and line-less threads out of the inline diff', () => {
    expect(getPRInlineCommentPlacement(comment({ side: 'LEFT' }))).toBeNull()
    expect(getPRInlineCommentPlacement(comment({ isOutdated: true }))).toBeNull()
    expect(getPRInlineCommentPlacement(comment({ line: undefined }))).toBeNull()
  })
})
