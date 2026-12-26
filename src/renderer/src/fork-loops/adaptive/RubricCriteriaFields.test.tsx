// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LoopRubric } from '../../../../shared/fork-loops/loop-rubric'
import { rubricDraftOf, type RubricDraft } from './rubric-draft'
import { rubricFromDraft } from './rubric-from-draft'
import { RubricCriteriaFields } from './RubricCriteriaFields'

const built = vi.fn<(rubric: LoopRubric | null) => void>()

function Form({
  stored,
  separateJudgeNeeded = false,
  assessorSupported = false
}: {
  stored?: LoopRubric
  separateJudgeNeeded?: boolean
  assessorSupported?: boolean
}): React.JSX.Element {
  const [rubric, setRubric] = useState<RubricDraft>(() => rubricDraftOf(stored))
  const [rubricAssessor, setRubricAssessor] = useState('')
  const result = rubricFromDraft(rubric, stored, false)
  built('error' in result ? null : (result.rubric ?? null))
  return (
    <RubricCriteriaFields
      rubric={rubric}
      comparesVersions={false}
      hostJudgesRubrics
      separateJudgeNeeded={separateJudgeNeeded}
      assessorSupported={assessorSupported}
      rubricAssessor={rubricAssessor}
      onAssessorChange={setRubricAssessor}
      errors={new Set('error' in result ? [result.error] : [])}
      problem={null}
      idPrefix="goal"
      onChange={setRubric}
    />
  )
}

function lastBuilt(): LoopRubric {
  const rubric = built.mock.lastCall?.[0]
  if (!rubric) {
    throw new Error('the form is complete')
  }
  return rubric
}

const press = (scope: HTMLElement, name: string): void => {
  fireEvent.click(within(scope).getByRole('button', { name }))
}
const type = (scope: HTMLElement, label: string, value: string): void => {
  fireEvent.change(within(scope).getByLabelText(label), { target: { value } })
}
const choose = (scope: HTMLElement, label: string, option: string): void => {
  fireEvent.keyDown(within(scope).getByRole('combobox', { name: label }), { key: 'ArrowDown' })
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' })
}
const criterion = (n: number): HTMLElement => screen.getByRole('group', { name: `Criterion ${n}` })
const labels = (scope: HTMLElement): (string | null)[] =>
  [...scope.querySelectorAll('label')].map(({ textContent }) => textContent)

afterEach(() => {
  cleanup()
  built.mockReset()
})

it('asks for no more than a pass and a failure until someone wants more', () => {
  const { container } = render(<Form />)
  press(container, 'Add criterion')
  expect(labels(container)).toEqual([
    'What is judged',
    'What a pass looks like',
    'What a failure looks like',
    'Weight',
    'Judged from'
  ])
  for (const name of ['More options', 'More rubric options']) {
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false')
  }
})

it('offers a separate judge only once a criterion exists, and keeps the choice', () => {
  const { container } = render(<Form separateJudgeNeeded assessorSupported />)
  expect(screen.queryByRole('combobox', { name: 'Separate judge' })).not.toBeInTheDocument()
  press(container, 'Add criterion')
  choose(container, 'Separate judge', 'Claude — runs without tools')
  expect(screen.getByRole('combobox', { name: 'Separate judge' })).toHaveTextContent('Claude')
})

it('says when the host cannot take a separate judge', () => {
  const { container } = render(<Form separateJudgeNeeded />)
  press(container, 'Add criterion')
  expect(
    screen.getByText(
      "This host's Quirky version can't take a separate judge. Update Quirky on the host."
    )
  ).toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'Separate judge' })).not.toBeInTheDocument()
})

it('builds three scores, a lower pass, two files and one of two that must pass', () => {
  const { container } = render(<Form />)
  press(container, 'Add criterion')
  const first = criterion(1)
  type(first, 'What is judged', 'Sources')
  press(first, 'More options')
  press(first, 'Add a score')
  type(first, 'Score 2, the best', 'Every claim has a source')
  type(first, 'Score 1', 'Most claims have a source')
  type(first, 'Score 0, the worst', 'No claim has a source')
  choose(first, 'Passes from', 'Score 1')
  choose(first, 'Weight', 'Counts toward the result')
  press(first, 'Add evidence')
  type(
    within(first).getByRole('group', { name: 'Evidence 2' }),
    'File path in the workspace',
    'a.md'
  )
  expect(within(first).getByText('A pass needs all of this evidence.')).toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: 'How many must pass' })).not.toBeInTheDocument()

  press(container, 'Add criterion')
  const second = criterion(2)
  type(second, 'What is judged', 'Readable')
  type(second, 'What a pass looks like', 'Easy')
  type(second, 'What a failure looks like', 'Hard')
  choose(second, 'Weight', 'Counts toward the result')
  choose(container, 'How many must pass', 'At least 1')
  press(container, 'More rubric options')
  fireEvent.click(
    screen.getByRole('checkbox', { name: 'Ask up to three times when the answer is unclear' })
  )

  expect(lastBuilt()).toMatchObject({
    rubric: {
      minimumScored: 1,
      criteria: [
        {
          role: 'scored',
          anchors: [
            { score: 0, observable: 'No claim has a source' },
            { score: 1, observable: 'Most claims have a source' },
            { score: 2, observable: 'Every claim has a source' }
          ],
          passAt: 1,
          evidence: ['diff', 'text']
        },
        { role: 'scored', passAt: 1, evidence: ['diff'] }
      ]
    },
    artifacts: [{ kind: 'diff' }, { kind: 'text', path: 'a.md' }],
    maxSamples: 3
  })
})

it('shows everything a rubric file says, and lets go of a file no criterion needs', () => {
  const stored: LoopRubric = {
    rubric: {
      version: 1,
      id: 'brief',
      revision: 3,
      criteria: [
        {
          id: 'clear',
          name: 'Clear',
          role: 'mandatory',
          anchors: [
            { score: 0, observable: 'Unclear' },
            { score: 1, observable: 'Clear\nand short' }
          ],
          passAt: 1,
          evidence: ['text'],
          artifacts: ['brief', 'summary']
        }
      ],
      minimumScored: 0
    },
    requirements: 'Explain the outage',
    artifacts: [
      { id: 'brief', kind: 'text', path: 'brief.md' },
      { id: 'summary', kind: 'text', path: 'summary.md' },
      { id: 'style', kind: 'text', path: 'style.md' }
    ],
    maxSamples: 1,
    pairwise: false
  }
  render(<Form stored={stored} />)
  expect(screen.getByLabelText('What a pass looks like')).toHaveValue('Clear\nand short')
  expect(screen.getByLabelText('What the work must achieve (optional)')).toHaveValue(
    'Explain the outage'
  )
  const second = within(criterion(1)).getByRole('group', { name: 'Evidence 2' })
  expect(within(second).getByLabelText('File path in the workspace')).toHaveValue('summary.md')
  const extra = screen.getByRole('list', { name: 'The judge also reads' })
  expect(extra).toHaveTextContent('style.md')
  expect(lastBuilt()).toEqual(stored)

  press(extra, "Don't show the judge style.md")
  expect(lastBuilt()).toEqual({
    ...stored,
    rubric: { ...stored.rubric, revision: 4 },
    artifacts: stored.artifacts.slice(0, 2)
  })
})

it('says how a path is written when one points outside the workspace', () => {
  const { container } = render(<Form />)
  press(container, 'Add criterion')
  type(container, 'What is judged', 'The page')
  type(container, 'What a pass looks like', 'The total is shown.')
  type(container, 'What a failure looks like', 'The total is missing.')
  choose(container, 'Judged from', 'A screenshot')
  const error = 'A file path starts at the workspace folder, for example docs/page.png.'
  type(container, 'File path in the workspace', '/Users/me/page.png')
  expect(screen.getByText(error)).toBeInTheDocument()
  type(container, 'File path in the workspace', 'docs/page.png')
  expect(screen.queryByText(error)).not.toBeInTheDocument()
  expect(lastBuilt().rubric.criteria).toHaveLength(1)
})
