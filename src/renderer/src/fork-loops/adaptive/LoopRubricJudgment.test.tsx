// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { LoopRubricJudgmentView } from '../../../../shared/fork-loops/loop-rubric-judgment'
import { LoopRubricJudgment } from './LoopRubricJudgment'

const criterion: LoopRubricJudgmentView['criteria'][number] = {
  id: 'criterion-1',
  name: 'Covers the empty file',
  role: 'mandatory',
  status: 'pass',
  reason: null,
  disagreement: false,
  missingEvidence: [],
  score: 1,
  rationale: null,
  evidence: []
}
const judgment: LoopRubricJudgmentView = {
  id: 'judgment-1',
  signalId: 'rubric-1',
  rubricId: 'loop-rubric',
  rubricRevision: 2,
  objectiveRevision: 1,
  at: 1,
  outcome: 'unknown',
  reasons: [],
  criteria: [
    criterion,
    {
      ...criterion,
      id: 'criterion-2',
      name: 'Reads the report',
      status: 'unknown',
      missingEvidence: [{ kind: 'test-report', code: 'not_found' }]
    }
  ],
  artifacts: [],
  assessor: { binary: 'claude', model: null },
  calls: { count: 1, costUsd: null, unmeasured: 1 }
}

afterEach(cleanup)

it('shows a criterion it could not judge apart from a passing one, and an unknown cost', () => {
  render(<LoopRubricJudgment judgment={judgment} />)
  const [passed, unjudged] = screen.getAllByRole('listitem')
  expect(within(passed).getByText('Pass')).toBeInTheDocument()
  expect(within(unjudged).getByText('Could not judge')).toBeInTheDocument()
  expect(
    within(unjudged).getByText('Some of the evidence it needs was not available.')
  ).toBeInTheDocument()
  expect(
    screen.getByText('Judged by claude, rubric version 2 · 1 model call · cost not measured')
  ).toBeInTheDocument()
})
