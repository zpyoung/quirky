import { describe, expect, it } from 'vitest'
import { criticVerdict, type LoopCriticReview } from './loop-critic-gate'
import type { LoopFinding } from './loop-finding'

const review = (number: number, change: Partial<LoopCriticReview> = {}): LoopCriticReview => ({
  review: number,
  n: number,
  scope: 'loop',
  objectiveRevision: 1,
  input: `tree:${number}`,
  result: 'clear',
  open: [],
  reason: null,
  isUnreadable: false,
  ...change
})
const objected = (number: number, change: Partial<LoopCriticReview> = {}) =>
  review(number, { result: 'objected', open: ['f1'], ...change })
const unknown = (number: number, change: Partial<LoopCriticReview> = {}) =>
  review(number, { result: 'unknown', reason: 'timed out', ...change })
const finding = (state: LoopFinding['state'], change: Partial<LoopFinding> = {}): LoopFinding => ({
  id: 'f1',
  scope: 'loop',
  objectiveRevision: 1,
  raised: { review: 1, subject: 's', n: 1, attempt: 0, builderSession: 1 },
  claim: 'It throws',
  requirement: '',
  artifact: 'diff',
  quote: 'return items[0].name',
  state,
  closed: null,
  ...change
})

const verdict = (
  reviews: LoopCriticReview[],
  change: Partial<Parameters<typeof criticVerdict>[0]> = {}
) =>
  criticVerdict({
    reviews,
    findings: [],
    scope: 'loop',
    objectiveRevision: 1,
    currentInput: 'tree:1',
    reviewedThrough: 0,
    maxRounds: 3,
    ...change
  })

describe('criticVerdict', () => {
  it('asks for a review of this exact version, item and goal', () => {
    expect(verdict([review(1)])).toEqual({ kind: 'clear' })
    for (const [reviews, change] of [
      [[], {}],
      [[review(1)], { currentInput: 'tree:2' }],
      [[review(1)], { currentInput: null }],
      [[review(1)], { scope: 'item-1' }],
      [[review(1)], { objectiveRevision: 2 }],
      [[review(1, { input: null })], {}]
    ] as const) {
      expect(verdict([...reviews], change)).toEqual({ kind: 'review' })
    }
  })

  it('holds the work back while a finding is open, and asks again once it is fixed', () => {
    const reviews = [objected(1)]
    expect(verdict(reviews, { findings: [finding('open')] })).toEqual({ kind: 'objected', open: 1 })
    expect(verdict(reviews, { findings: [finding('fixed')] })).toEqual({ kind: 'review' })
  })

  it('accepts a dismissal without paying for another review', () => {
    expect(verdict([objected(1)], { findings: [finding('dismissed')] })).toEqual({ kind: 'clear' })
  })

  it('looks again when files return to a cleared version while a finding is open', () => {
    const reviews = [review(1), objected(2)]
    expect(verdict(reviews, { findings: [finding('open')] })).toEqual({ kind: 'review' })
  })

  it('stops after the rounds a person allowed, until they resume', () => {
    const reviews = [objected(1), objected(2), objected(3)]
    const state = { currentInput: 'tree:3', findings: [finding('open')] }
    expect(verdict(reviews, state)).toEqual({ kind: 'rounds-used', open: 1 })
    expect(verdict(reviews, { ...state, maxRounds: 4 })).toEqual({ kind: 'objected', open: 1 })
    expect(verdict(reviews, { ...state, reviewedThrough: 3 })).toEqual({
      kind: 'objected',
      open: 1
    })
  })

  it('counts work that was reviewed again after a pause as one round', () => {
    const reviews = [objected(1), objected(2, { n: 1 })]
    const state = { currentInput: 'tree:2', findings: [finding('open')], maxRounds: 2 }
    expect(verdict(reviews, state)).toEqual({ kind: 'objected', open: 1 })
    expect(verdict([...reviews, objected(3, { n: 2, input: 'tree:2' })], state)).toEqual({
      kind: 'rounds-used',
      open: 1
    })
  })

  it('retries one unusable answer, then stops instead of paying on', () => {
    const at = { currentInput: 'tree:2' }
    expect(verdict([unknown(2)], at)).toEqual({ kind: 'review' })
    expect(verdict([unknown(1), unknown(2)], at)).toEqual({
      kind: 'unavailable',
      reason: 'timed out'
    })
    expect(verdict([unknown(1), objected(3), unknown(2)], at)).toMatchObject({
      kind: 'review'
    })
    expect(verdict([unknown(1), unknown(2)], { ...at, reviewedThrough: 2 })).toEqual({
      kind: 'review'
    })
  })

  it('does not ask twice about something it cannot read', () => {
    const reviews = [unknown(1, { isUnreadable: true, reason: 'the diff is too large' })]
    expect(verdict(reviews)).toEqual({ kind: 'unavailable', reason: 'the diff is too large' })
    expect(verdict(reviews, { currentInput: 'tree:2' })).toEqual({ kind: 'review' })
  })
})
