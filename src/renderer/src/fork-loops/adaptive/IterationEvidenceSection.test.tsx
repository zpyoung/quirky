// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  makeExplanation,
  rubricExplanation,
  rubricObjective,
  unlabelledObjective
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveIterationDetail } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import type {
  ObjectiveExplanation,
  ObservationValue
} from '../../../../shared/fork-loops/adaptive-observation'
import { CRITIC_SIGNAL_ID } from '../../../../shared/fork-loops/loop-critic-hold'
import { IterationEvidenceSection } from './IterationEvidenceSection'

function parts(
  detail: AdaptiveIterationDetail,
  goalRevision = 1,
  objective = unlabelledObjective
): Record<string, string> {
  render(
    <IterationEvidenceSection
      adaptive={{ version: 1, evidenceScope: 'loop', objective }}
      goalRevision={goalRevision}
      detail={detail}
    />
  )
  const terms = screen.getAllByRole('term').map(({ textContent }) => textContent ?? '')
  const values = screen.getAllByRole('definition').map(({ textContent }) => textContent ?? '')
  return Object.fromEntries(terms.map((term, index) => [term, values[index]]))
}

afterEach(cleanup)

describe('IterationEvidenceSection', () => {
  it('names every check without its id and shows the action apart from a recommendation', () => {
    expect(
      parts({
        observations: [
          {
            seq: 1,
            at: 1,
            signalId: 'check-1',
            objectiveRevision: 1,
            reliability: 'deterministic',
            value: { kind: 'fail', detail: 'exit 1' }
          },
          {
            seq: 2,
            at: 1,
            signalId: 'check-2',
            objectiveRevision: 1,
            reliability: 'deterministic',
            value: { kind: 'pass' }
          },
          {
            seq: 3,
            at: 1,
            signalId: 'check-1',
            objectiveRevision: 0,
            reliability: 'deterministic',
            value: { kind: 'pass' },
            source: { kind: 'command', subject: 'pnpm test lexer' }
          }
        ],
        decision: {
          at: 2,
          explanation: makeExplanation({
            detail: '0 of 2 required signals pass; missing check-1 failed (exit 1)',
            unmet: [{ kind: 'signal', id: 'check-1', status: 'failed', detail: 'exit 1' }]
          })
        }
      })
    ).toEqual({
      'What was measured':
        'pnpm test parser: Fail · exit 1A check from an earlier goal: Passpnpm test lexer: Pass',
      'What was recommended': 'Not recorded',
      'What Quirky did': 'Started another iteration',
      Why: '0 of 2 required signals pass; missing pnpm test parser: failed (exit 1)'
    })
  })

  it("tells the critic's review apart from a check of an earlier goal", () => {
    const review = {
      seq: 1,
      at: 1,
      signalId: CRITIC_SIGNAL_ID,
      objectiveRevision: 1,
      reliability: 'judged' as const,
      value: { kind: 'pass' as const }
    }
    expect(
      parts({ observations: [review], decision: { at: 2, explanation: makeExplanation() } })[
        'What was measured'
      ]
    ).toBe("The critic's review: Pass")
  })

  it.each([
    [1, 'No test was skipped'],
    [2, 'condition-1']
  ])('names a check that did not run while the goal is the same (now %i)', (revision, name) => {
    const explanation = makeExplanation({
      detail: '1 of 2 required signals pass; missing condition-1 unclaimed',
      unmet: [{ kind: 'signal', id: 'condition-1', status: 'unclaimed' }]
    })
    expect(parts({ observations: [], decision: { at: 2, explanation } }, revision).Why).toBe(
      `1 of 2 required signals pass; missing ${name}: runs when the agent says it is done`
    )
  })

  it('shows advice the loop did not follow beside what it did', () => {
    const recommendation = {
      rule: 'B6' as const,
      granted: false,
      explanation: '',
      gainPerDollar: null
    }
    expect(
      parts({
        observations: [],
        decision: { at: 2, explanation: makeExplanation() },
        recommendation
      })
    ).toMatchObject({
      'What was recommended':
        "Don't start another attempt. The last measured attempts used one approach and gained nothing.",
      'What Quirky did': 'Started another iteration'
    })
  })

  it('never shows the code of a rubric, which a title already says', () => {
    const judged = (value: ObservationValue, explanation: ObjectiveExplanation) =>
      parts(
        {
          observations: [
            {
              seq: 1,
              at: 1,
              signalId: 'rubric-1',
              objectiveRevision: 1,
              reliability: 'judged',
              value
            }
          ],
          decision: { at: 2, explanation }
        },
        1,
        rubricObjective
      )
    expect(
      judged({ kind: 'fail', detail: 'mandatory_failed:criterion-1' }, rubricExplanation())
    ).toMatchObject({
      'What was measured': 'Greeting: Fail',
      Why: '0 of 1 required signals pass; missing Greeting: failed'
    })
    cleanup()
    const reason = 'assessor-missed-pictures'
    const sentence = "An answer was dropped, because the judge didn't get to see every picture."
    expect(
      judged({ kind: 'unknown', reason }, rubricExplanation('unavailable', reason))
    ).toMatchObject({
      'What was measured': `Greeting: Not measured · ${sentence}`,
      Why: `0 of 1 required signals pass; missing Greeting: couldn't be measured (${sentence})`
    })
  })

  it('says so when nothing was recorded', () => {
    expect(new Set(Object.values(parts({ observations: [], decision: null })))).toEqual(
      new Set(['Not recorded'])
    )
  })
})
