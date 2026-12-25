import { describe, expect, it } from 'vitest'
import { compareShadowOutcomes, recordShadowOutcome, type ShadowOutcome } from './shadow-outcome'
import { proposeShadowAction, type ShadowProposal, type ShadowResult } from './shadow-ranking'
import {
  ALTERNATION,
  check,
  freezeAt,
  recordingOf,
  timeOf,
  turnEnd
} from './shadow-recording.test-fixture'
import type { ShadowDelivery, ShadowInputName } from './shadow-snapshot'

const deliveries = [check('unit-1', 2, 'failed'), turnEnd('turn-end', 3)]
const alternating = { findings: [{ finding: ALTERNATION, events: [] }] }
const resetAdvice = {
  ...alternating,
  cooldowns: [{ action: 'independent_review', until: timeOf(90) }]
}

function propose(position: number, inputs: Partial<Record<ShadowInputName, unknown>> = {}) {
  const result = proposeShadowAction(freezeAt(recordingOf(deliveries, inputs), position), {
    withheld: new Set()
  })
  if (result.status !== 'proposed') {
    throw new Error(`Refused: ${result.reason}`)
  }
  return result
}

const taken = (action: string, position: number, by = 'host') => ({
  position,
  action,
  by,
  events: []
})

function record(proposal: ShadowProposal, action: unknown, later: ShadowDelivery[] = []) {
  const read = recordShadowOutcome(proposal, { taken: action, later })
  if (read.status !== 'recorded') {
    throw new Error(`Refused: ${read.reason}`)
  }
  return read.outcome
}

describe('recording what happened', () => {
  const { proposal } = propose(20)

  it('takes the first check the host observed after the action', () => {
    const byAgent = check('claimed', 24, 'passed', { actor: { kind: 'agent', id: null } })
    const redelivered = { ...check('unit-1', 2, 'failed'), position: 25 }
    const later = [
      check('late', 30, 'passed'),
      check('unit-3', 28, 'failed'),
      check('waiting', 26, 'pending'),
      redelivered,
      byAgent,
      check('before-action', 21, 'passed')
    ]
    expect(record(proposal, taken('continue', 22), later)).toMatchObject({
      proposal: proposal.id,
      taken: { action: 'continue' },
      next: { event: 'unit-3', status: 'failed', position: 28 }
    })
  })

  it('keeps an unreported action and a missing check unknown', () => {
    expect(record(proposal, { unknown: 'not_reported' })).toMatchObject({
      taken: { unknown: 'not_reported' },
      next: { unknown: 'not_observed' }
    })
  })

  it("refuses an action from before the proposal or one it can't read", () => {
    const refused = (value: unknown) => recordShadowOutcome(proposal, { taken: value, later: [] })
    expect(refused(taken('continue', 20))).toEqual({ status: 'refused', reason: 'before_as_of' })
    expect(refused({ ...taken('continue', 21), note: 'why' })).toEqual({
      status: 'refused',
      reason: 'malformed_action'
    })
  })
})

describe('comparing', () => {
  const steady = propose(20)
  const reviewed = propose(21, alternating)
  const resetting = propose(22, resetAdvice)
  const abstained = propose(23, { findings: undefined })
  const refused: ShadowResult = proposeShadowAction({ version: 9 }, { withheld: new Set() })
  const passed = [check('unit-2', 40, 'passed')]
  const results = [steady, reviewed, resetting, abstained, refused]
  const outcomes: ShadowOutcome[] = [
    record(steady.proposal, taken('fresh_context', 30), passed),
    record(reviewed.proposal, taken('independent_review', 30)),
    record(resetting.proposal, taken('continue', 30), passed),
    record(abstained.proposal, taken('continue', 30))
  ]

  it('counts disagreement, coverage and resets worth a second look', () => {
    expect(compareShadowOutcomes(results, outcomes)).toEqual({
      policies: ['recovery-ladder-1'],
      proposals: 4,
      refused: { unsupported_version: 1 },
      coverage: {
        complete: 3,
        partial: 0,
        unknown: 1,
        abstained: 1,
        actionKnown: 4,
        observedNext: 2,
        unmatched: 0
      },
      disagreement: {
        compared: 3,
        agreed: 1,
        pairs: expect.arrayContaining([
          { proposed: 'continue', taken: 'fresh_context', proposals: [steady.proposal.id] },
          { proposed: 'fresh_context', taken: 'continue', proposals: [resetting.proposal.id] }
        ])
      },
      potentiallyUnnecessaryResets: {
        taken: { resets: 1, proposals: [steady.proposal.id] },
        proposed: { resets: 1, proposals: [resetting.proposal.id] }
      }
    })
  })

  it('counts a replayed proposal and outcome once, in any order', () => {
    const replayed = [propose(20), ...results].toReversed()
    expect(compareShadowOutcomes(replayed, [...outcomes, ...outcomes].toReversed())).toEqual(
      compareShadowOutcomes(results, outcomes)
    )
  })

  it('keeps the check after the action, not one from before anyone reported it', () => {
    const early = record(steady.proposal, { unknown: 'not_reported' }, [
      check('early', 25, 'failed')
    ])
    const complete = record(steady.proposal, taken('fresh_context', 30), passed)
    for (const order of [
      [early, complete],
      [complete, early]
    ]) {
      expect(compareShadowOutcomes([steady], order)).toEqual(
        compareShadowOutcomes([steady], [complete])
      )
    }
  })

  it('leaves out a reset the user asked for, and contradictory records', () => {
    const byUser = record(steady.proposal, taken('fresh_context', 30, 'user'))
    const conflicting = record(steady.proposal, taken('continue', 30))
    expect(compareShadowOutcomes([steady], [byUser]).potentiallyUnnecessaryResets.taken).toEqual({
      resets: 0,
      proposals: []
    })
    for (const order of [
      [byUser, conflicting, byUser],
      [conflicting, byUser, conflicting]
    ]) {
      expect(compareShadowOutcomes([steady], order).coverage.actionKnown).toBe(0)
    }
  })
})
