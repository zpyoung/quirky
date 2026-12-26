// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { LoopRubricJudgmentView } from '../../../../shared/fork-loops/loop-rubric-judgment'
import { completeObjective } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { LoopRubricJudgment } from './LoopRubricJudgment'

const criterion: LoopRubricJudgmentView['criteria'][number] = {
  id: 'criterion-1',
  name: 'Covers the empty file',
  role: 'scored',
  status: 'pass',
  reason: null,
  disagreement: false,
  missingEvidence: [],
  score: 3,
  rationale: null,
  evidence: ['report', 'checks']
}
const judgment: LoopRubricJudgmentView = {
  id: 'judgment-1',
  signalId: 'rubric-1',
  rubricId: 'loop-rubric',
  rubricRevision: 2,
  objectiveRevision: 1,
  at: 1,
  outcome: 'unknown',
  reasons: ['mandatory_unknown:criterion-2'],
  criteria: [
    criterion,
    {
      ...criterion,
      id: 'criterion-2',
      name: 'Reads the report',
      role: 'mandatory',
      status: 'unknown',
      score: null,
      evidence: [],
      missingEvidence: [{ kind: 'text', code: 'not_found', artifactId: 'plan' }]
    }
  ],
  artifacts: [
    { id: 'report', kind: 'text', digest: 'a', unavailable: null, path: 'docs/report.md' },
    { id: 'plan', kind: 'text', digest: null, unavailable: 'not_found', path: 'docs/plan.md' },
    { id: 'checks', kind: 'test-report', digest: 'b', unavailable: null }
  ],
  assessor: { binary: 'claude', model: null },
  calls: { count: 1, costUsd: null, unmeasured: 1 }
}

afterEach(cleanup)

function renderJudgment(
  calls: Partial<LoopRubricJudgmentView['calls']> = {},
  overrides: Partial<LoopRubricJudgmentView> = {}
): void {
  render(
    <LoopRubricJudgment
      judgment={{ ...judgment, ...overrides, calls: { ...judgment.calls, ...calls } }}
      adaptive={{ version: 1, evidenceScope: 'loop', objective: completeObjective }}
    />
  )
}

it('shows a criterion it could not judge apart from a passing one, and an unknown cost', () => {
  renderJudgment()
  const [passed, unjudged] = screen.getAllByRole('listitem')
  expect(within(passed).getByText('Pass · score 3')).toBeInTheDocument()
  expect(within(unjudged).getByText('Could not judge')).toBeInTheDocument()
  expect(within(passed).getByText('Based on: docs/report.md, Check output')).toBeInTheDocument()
  expect(within(unjudged).getByText('Missing: docs/plan.md')).toBeInTheDocument()
  expect(screen.getByText("Reads the report couldn't be judged.")).toBeInTheDocument()
  expect(
    screen.getByText('Judged by claude, rubric version 2 · 1 model call · cost not measured')
  ).toBeInTheDocument()
})

it('names the version of the question the judge was asked, once the host knows it', () => {
  renderJudgment({ costUsd: 0.01, unmeasured: 0 }, { promptVersion: 3 })
  expect(
    screen.getByText(
      'Judged by claude, rubric version 2, judge prompt version 3 · 1 model call · $0.01'
    )
  ).toBeInTheDocument()
})

it('says why evidence that is there was of no use, and that an answer was dropped', () => {
  const [, unjudged] = judgment.criteria
  renderJudgment(
    {},
    {
      criteria: [
        { ...unjudged, missingEvidence: [{ kind: 'screenshot', code: 'too_large' }] },
        {
          ...unjudged,
          id: 'criterion-3',
          missingEvidence: [{ kind: 'text', code: 'not_found', artifactId: 'plan' }]
        }
      ],
      artifacts: [
        ...judgment.artifacts,
        { id: 'wide', kind: 'screenshot', digest: null, unavailable: 'too_large', path: 'a.png' },
        { id: 'cut', kind: 'screenshot', digest: null, unavailable: 'unreadable', path: 'b.png' },
        { id: 'none', kind: 'screenshot', digest: null, unavailable: 'not_found', path: 'c.png' }
      ],
      missedPictures: true
    }
  )
  const [first, second] = screen.getAllByRole('listitem')
  expect(
    within(first).getByText("Couldn't be used: a.png (too large), b.png (damaged or unreadable)")
  ).toBeInTheDocument()
  expect(within(first).getByText('Missing: c.png')).toBeInTheDocument()
  expect(within(second).queryByText(/Couldn't be used/)).not.toBeInTheDocument()
  expect(
    screen.getByText("An answer was dropped, because the judge didn't get to see every picture.")
  ).toBeInTheDocument()
})

it('does not say that evidence is missing for a reason only a newer host knows', () => {
  const [, unjudged] = judgment.criteria
  renderJudgment(
    {},
    {
      criteria: [{ ...unjudged, missingEvidence: [{ kind: 'text', code: 'needs_consent' }] }],
      artifacts: [
        { id: 'note', kind: 'text', digest: null, unavailable: 'needs_consent', path: 'note.md' }
      ]
    }
  )
  expect(screen.getByText("Couldn't be used: note.md")).toBeInTheDocument()
  expect(screen.queryByText(/^Missing/)).not.toBeInTheDocument()
})

it('does not show a cost under a cent as nothing', () => {
  renderJudgment({ costUsd: 0.0042, unmeasured: 0 })
  expect(screen.getByText(/· 1 model call · \$0\.0042$/)).toBeInTheDocument()
})

it('says which version was preferred, and when only the order decided it', () => {
  renderJudgment(
    {},
    {
      comparison: {
        incumbent: { n: 3, attempt: 0 },
        incumbentOutcome: 'pass',
        result: 'inconclusive',
        reason: 'optional_preferences',
        criteria: [
          {
            id: 'criterion-1',
            name: 'Reads well',
            role: 'preference',
            preferred: 'disagreement',
            rationales: { newerFirst: 'The first one flows better.', olderFirst: null },
            evidence: []
          }
        ]
      }
    }
  )
  expect(screen.getByText('Compared with iteration 3')).toBeInTheDocument()
  expect(screen.getByText('No clear preference between the versions')).toBeInTheDocument()
  expect(screen.getByText('The answer changed with the order')).toBeInTheDocument()
  expect(
    screen.getByText('With this version first: The first one flows better.')
  ).toBeInTheDocument()
})
