// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  makeExplanation,
  makeReading
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { adaptiveLoopView } from '../../../../shared/fork-loops/adaptive-loop-view'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { AdaptiveNextStep, AdaptiveSummary } from './AdaptiveSummary'

function renderSummary(loop: LoopSnapshot): void {
  const view = adaptiveLoopView(loop, 0)
  if (!view) {
    throw new Error('the loop has no goal')
  }
  render(<AdaptiveSummary view={view} confirmReadings={2} />)
}

afterEach(cleanup)

describe('AdaptiveSummary', () => {
  it('says a reading is missing instead of showing a zero', () => {
    renderSummary(
      makeAdaptiveLoop(improveObjective, makeExplanation({ current: makeReading(140) }))
    )
    expect(screen.getAllByText('No reading')).toHaveLength(2)
    expect(screen.getByText('140 ms')).toBeInTheDocument()
    expect(screen.queryByText(/^0/)).not.toBeInTheDocument()
  })

  it('says there is no evidence when the last decision was about an earlier goal', () => {
    renderSummary(
      makeAdaptiveLoop(completeObjective, makeExplanation({ objectiveRevision: 1 }), {
        objective: {
          revision: 2,
          decision: { at: 1, explanation: makeExplanation({ outcome: 'succeeded' }) }
        }
      })
    )
    expect(screen.getByText('Quirky has no evidence for this goal yet.')).toBeInTheDocument()
    expect(screen.getByText('Not measured')).toBeInTheDocument()
    expect(screen.queryByText('Pass')).not.toBeInTheDocument()
  })
})

it('says on which day a sample that is not due today comes', () => {
  const nextStep = (at: number): HTMLElement => {
    cleanup()
    render(<AdaptiveNextStep next={{ code: 'sample', at }} reason={null} />)
    return screen.getByText(/^Quirky takes the next sample\./)
  }
  const later = Date.now() + 5 * 86_400_000
  const year = String(new Date(later).getFullYear())
  expect(nextStep(later)).toHaveTextContent(year)
  expect(nextStep(Date.now() + 60_000)).not.toHaveTextContent(year)
})
