import { describe, expect, it } from 'vitest'
import { reviewToMergeFirst, type ReviewMergeTarget } from './review-merge-dependency'

const parent = { number: 37, headRefName: 'feature/parent' }
const waiting: ReviewMergeTarget = {
  state: 'open',
  baseRefName: 'feature/parent',
  mergeDependency: parent
}

describe('reviewToMergeFirst', () => {
  it('names the open review whose branch this one would merge into', () => {
    expect(reviewToMergeFirst(waiting)).toEqual(parent)
  })

  it.each<{ reason: string; review: ReviewMergeTarget }>([
    {
      reason: 'an older host sent no dependency',
      review: { state: 'open', baseRefName: 'feature/parent' }
    },
    { reason: 'the base is unknown', review: { state: 'open', mergeDependency: parent } },
    { reason: 'the review was retargeted', review: { ...waiting, baseRefName: 'main' } },
    { reason: 'the review is a draft', review: { ...waiting, state: 'draft' } },
    { reason: 'the review is closed', review: { ...waiting, state: 'closed' } },
    { reason: 'the review is merged', review: { ...waiting, state: 'merged' } }
  ])('holds nothing when $reason', ({ review }) => {
    expect(reviewToMergeFirst(review)).toBeNull()
  })
})
