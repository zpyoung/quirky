import { expect, it } from 'vitest'
import { BehaviorReviewSchema, leadingPassage, type BehaviorReview } from './behavior-review'
import {
  behaviorReviewSummary,
  behaviorSideText,
  ENGLISH_BEHAVIOR_WORDS
} from './behavior-review-text'

const version = { generation: 'g', complete: true, capturedAt: 1 }

function review(over: Record<string, unknown> = {}): BehaviorReview {
  return BehaviorReviewSchema.parse({
    basis: 'pinned-trees',
    before: version,
    after: version,
    partial: false,
    changes: [],
    omitted: 0,
    notCompared: 0,
    ...over
  })
}

function change(over: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    kind: 'call_removed',
    materiality: 'low',
    capability: { path: 'a.ts', symbol: null },
    triggers: [],
    before: null,
    after: null,
    outcomes: [],
    risks: [],
    unknowns: [],
    tests: [],
    ...over
  }
}

it('never reads an empty review as proof that nothing changed', () => {
  expect(behaviorReviewSummary(review({ partial: true }))).toBe(
    'No behavioral changes were found. This doesn’t prove that nothing changed.\nPart of the code couldn’t be compared.'
  )
})

it('lists the first changes and counts the rest, including ones the host left out', () => {
  const changes = Array.from({ length: 7 }, (_, at) => change({ id: `c${at}` }))
  const text = behaviorReviewSummary(review({ changes, omitted: 4 }))
  expect(text.split('\n')[0]).toBe('11 behavioral changes.')
  expect(text).toContain('6 more changes not listed here.')
})

it('keeps a change of a kind or risk it can’t name, and drops only the risk', () => {
  const [kept] = review({
    changes: [change({ kind: 'cache_changed', risks: [{ claim: 'cache_can_go_stale' }] })]
  }).changes
  expect(kept).toMatchObject({ kind: 'code_changed', risks: [] })
})

it('tells a side by what differs from the other one', () => {
  const side = { conditions: ['open'], handling: 'awaited', passages: [] }
  const [changed] = review({
    changes: [change({ before: side, after: { ...side, handling: 'detached' } })]
  }).changes
  expect(changed && behaviorSideText(changed, 'before', ENGLISH_BEHAVIOR_WORDS)).toBe(
    'Waits for the result'
  )
  expect(changed && behaviorSideText(changed, 'after', ENGLISH_BEHAVIOR_WORDS)).toBe(
    'Doesn’t wait for the result'
  )
})

it('leads to a changed file before one that only explains the change', () => {
  const passage = (side: string, path: string) => ({ side, path, line: 1, endLine: 1 })
  const [moved] = review({
    changes: [
      change({
        before: { conditions: [], passages: [passage('before', 'changed.ts')] },
        after: { conditions: [], passages: [passage('after', 'config.ts')] }
      })
    ]
  }).changes
  expect(moved && leadingPassage(moved, new Set(['changed.ts']))?.path).toBe('changed.ts')
  expect(moved && leadingPassage(moved, new Set())?.path).toBe('config.ts')
})
