import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { caseDocuments } from './case-documents'
import { verifyCase } from './case-verification'
import { caseFactsSchema, evaluationCaseSchema, type EvaluationCase } from './evaluation-case'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

type Provenance = EvaluationCase['facts']['provenance']
type State = Provenance['sources'][number]['state']
const STATEMENT = 'The new function gives one more than the requirement asks for.'

function pullRequestCase({
  state,
  method = 'git-history',
  hasBehavior = false,
  label = 'defect'
}: {
  state?: State
  method?: 'git-history' | 'reproduction'
  hasBehavior?: boolean
  label?: EvaluationCase['facts']['label']
}): EvaluationCase {
  const value = smallCase('sum', label, 3)
  return {
    ...value,
    facts: {
      ...value.facts,
      provenance: {
        origin: 'historical',
        sources: [{ kind: 'pull-request', id: '#7', digest: null, ...(state && { state }) }],
        confirmation: { method, detail: 'A later change corrected it.' },
        notes: null
      }
    },
    answers: {
      ...value.answers,
      ...(hasBehavior && {
        behavior: {
          category: 'other',
          expected: [
            {
              id: 'adds-sum',
              path: 'answer.js',
              line: 1,
              basis: 'observed',
              statement: STATEMENT,
              recordedAs: [{ kind: 'function_added', path: 'answer.js', symbol: 'sum' }]
            }
          ]
        }
      })
    }
  }
}

it.each([
  ['an open pull request', { state: 'open' }, false],
  ['a closed pull request', { state: 'closed' }, false],
  ['a merged pull request', { state: 'merged' }, true],
  ['a pull request in an older file', {}, true],
  ['an open pull request and a test that fails', { state: 'open', method: 'reproduction' }, true],
  ['an open pull request without a defect', { state: 'open', label: 'clean-control' }, true],
  ['behaviour changes and a merged pull request', { state: 'merged', hasBehavior: true }, true],
  ['behaviour changes and an unknown pull request', { hasBehavior: true }, false],
  [
    'behaviour changes and an open pull request',
    { state: 'open', method: 'reproduction', hasBehavior: true },
    true
  ]
] as const)('checks what confirms a case with %s', (_name, input, isAccepted) => {
  const value = pullRequestCase(input)
  const parsed = evaluationCaseSchema.safeParse(value)
  expect(parsed.success).toBe(isAccepted)
  if (!parsed.success) {
    expect(parsed.error.issues.map(({ message }) => message)).toEqual([
      expect.stringContaining('pull request')
    ])
  }
  // A project may hold it from before the rule, and must still be able to read it.
  expect(caseFactsSchema.parse(value.facts)).toEqual(value.facts)
})

it('shows expected behaviour changes to evaluators only, and finds one in the requirements', async () => {
  const { db, workspaces, repositories } = await openDatasetFixture()
  cleanups.push(() => db.close())
  const { facts, participant, answers } = pullRequestCase({ state: 'merged', hasBehavior: true })
  const about = caseDocuments({ participant, answers }).filter(({ text }) =>
    text.includes(STATEMENT)
  )
  expect(about.map(({ id, audience }) => [id, audience])).toEqual([['behavior', 'evaluator']])

  const leaksWith = async (requirements: string) => {
    const body = { participant: { ...participant, requirements }, answers }
    const checks = await verifyCase({ facts, body }, workspaces, repositories)
    return checks.find(({ part }) => part === 'hidden-answers')
  }
  expect(await leaksWith(participant.requirements)).toMatchObject({ passed: true })
  expect(await leaksWith(`${participant.requirements}\n${STATEMENT}`)).toMatchObject({
    passed: false,
    detail: 'expected behaviour: requirements'
  })
})
