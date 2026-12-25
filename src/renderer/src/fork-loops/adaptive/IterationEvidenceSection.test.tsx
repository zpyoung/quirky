// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  completeObjective,
  makeExplanation
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveIterationDetail } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import { IterationEvidenceSection } from './IterationEvidenceSection'

function parts(detail: AdaptiveIterationDetail): Record<string, string> {
  render(
    <IterationEvidenceSection
      adaptive={{ version: 1, evidenceScope: 'loop', objective: completeObjective }}
      detail={detail}
    />
  )
  const terms = screen.getAllByRole('term').map(({ textContent }) => textContent ?? '')
  const values = screen.getAllByRole('definition').map(({ textContent }) => textContent ?? '')
  return Object.fromEntries(terms.map((term, index) => [term, values[index]]))
}

afterEach(cleanup)

describe('IterationEvidenceSection', () => {
  it('shows the action without passing it off as a recommendation', () => {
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
          }
        ],
        decision: { at: 2, explanation: makeExplanation() }
      })
    ).toEqual({
      'What was measured': 'Parser tests: Fail · exit 1',
      'What was recommended': 'Not recorded',
      'What Quirky did': 'Started another iteration',
      Why: 'The parser tests still fail.'
    })
  })

  it('says so when nothing was recorded', () => {
    expect(new Set(Object.values(parts({ observations: [], decision: null })))).toEqual(
      new Set(['Not recorded'])
    )
  })
})
