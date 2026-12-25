import { afterEach, expect, it } from 'vitest'
import {
  behaviorPlan,
  claimed,
  decideClaims,
  describing
} from '../contracts/behavior-comparison-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import { openComparisonFixture, recorded } from '../contracts/reviewer-comparison-fixture'
import type { CaseBehavior, EvaluationCase } from '../dataset/evaluation-case'
import type { Partition } from '../dataset/family-partitions'
import { decideClaim } from './claim-judgement'
import { decideFinding } from './review-judgement'
import { readExperiment, readUndecided } from './review-reads'
import type { Finding } from './review-report'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open(cases: readonly EvaluationCase[]) {
  const fixture = await openComparisonFixture(
    cases.map((item): [EvaluationCase, Partition] => [item, 'development'])
  )
  cleanups.push(() => fixture.db.close())
  return fixture
}

const SUM = smallCase('sum', 'defect', 3)
const DOUBT: Finding = {
  path: 'answer.js',
  line: 1,
  severity: 'medium',
  expected: 'The answer stays correct.',
  observed: 'The export has a strange name.',
  reproduction: null,
  evidence: [{ path: 'answer.js', line: 1 }]
}
const EXPECTED: CaseBehavior['expected'] = [
  {
    id: 'returns-more',
    path: 'answer.js',
    line: 1,
    basis: 'observed',
    statement: 'It returns one more.',
    recordedAs: [{ kind: 'function_added', path: 'answer.js', symbol: 'sum' }]
  },
  {
    id: 'callers-may-fail',
    path: 'answer.js',
    line: null,
    basis: 'conditional',
    statement: 'Callers that compare the answer fail.',
    recordedAs: []
  }
]
const DESCRIBED: EvaluationCase = {
  ...SUM,
  answers: { ...SUM.answers, behavior: { category: 'other', expected: EXPECTED } }
}

it('counts what a person decides about claims, which are never findings', async () => {
  const said = claimed('It answers four.')
  const fixture = await open([DESCRIBED])
  const reviewId = fixture.approve(
    behaviorPlan([DESCRIBED], {
      runner: recorded([
        describing(DESCRIBED, 'a', [DOUBT]),
        // Once more in other case and spacing is still one claim.
        describing(DESCRIBED, 'b', [], [said, claimed('It  ANSWERS four.')])
      ])
    })
  )
  await fixture.runs.advance(reviewId, () => true)
  const { store, experiments } = fixture
  const undecided = () => readUndecided({ experiments }, store, reviewId)
  const page = () => readExperiment(fixture, store, reviewId, 0, () => false)
  const [group] = fixture.judge(reviewId).groups
  const [made] = fixture.behavior(reviewId)?.claims ?? []
  if (!group || !made) {
    throw new Error('Expected a finding and a claim')
  }
  const rule = (groupId: string, correct: boolean, expectedIds: string[]) => () =>
    decideClaim(
      store,
      store.get(reviewId),
      fixture.judge(reviewId),
      fixture.behavior(reviewId) ?? { claims: [] },
      groupId,
      { correct, expectedIds, note: 'Read the code.' },
      'owner'
    )

  expect(undecided()).toMatchObject({ remaining: 1, claims: { remaining: 0, next: null } })
  expect(rule(group.groupId, true, [])).toThrow('finding_not_found')
  expect(() =>
    decideFinding(
      store,
      store.get(reviewId),
      fixture.judge(reviewId),
      made.groupId,
      { verdict: 'false-alarm', note: 'It cannot happen.' },
      'owner'
    )
  ).toThrow('finding_not_found')
  expect(store.rulings(reviewId)).toEqual([])
  fixture.rejectUndecided(reviewId)

  // Only the claim is left. Until it is decided, the results would tell whose it is.
  expect(page().results).toMatchObject({
    undecided: 0,
    undecidedClaims: 1,
    behavior: null,
    arms: [{ all: { cleanFalsePositives: null } }, { all: { cleanFalsePositives: null } }]
  })
  const offered = undecided()
  expect(offered).toMatchObject({
    remaining: 0,
    next: null,
    claims: {
      remaining: 1,
      next: { claim: said, expected: [{ id: 'returns-more' }, { id: 'callers-may-fail' }] }
    }
  })
  expect(JSON.stringify(offered)).not.toMatch(/armId|repeat|Reviewer [ab]|recordedAs/)

  expect(rule(made.groupId, true, ['callers-may-fail'])).toThrow('claim_basis_differs')
  expect(rule(made.groupId, true, ['wrong-answer'])).toThrow('expected_change_not_found')
  expect(store.rulings(reviewId)).toHaveLength(1)
  rule(made.groupId, true, ['returns-more'])()
  expect(rule(made.groupId, false, [])).toThrow('already_decided')

  expect(page().results).toMatchObject({
    undecidedClaims: 0,
    behavior: {
      arms: [
        {
          claims: { supported: 0, inferred: 0, wrong: 0 },
          changes: { covered: 0, misstated: 0, omitted: 2, of: 2 }
        },
        {
          claims: { supported: 1, inferred: 0, wrong: 0 },
          changes: { covered: 1, misstated: 0, omitted: 1, of: 2 },
          recall: { count: 0, of: 1 },
          precision: { count: 0, of: 0 }
        }
      ],
      records: { coverage: { count: 1, of: 2 } }
    }
  })
})

it('keeps a withdrawn case in sight, with its confirmation but without its category', async () => {
  const pull = (family: string, state: 'merged' | undefined): EvaluationCase => {
    const item = smallCase(family, 'defect', 3)
    return {
      ...item,
      facts: {
        ...item.facts,
        provenance: {
          ...item.facts.provenance,
          sources: [{ kind: 'pull-request', id: '#12', digest: null, state }],
          confirmation: { method: 'git-history', detail: 'A later change corrected it.' }
        }
      }
    }
  }
  const reproduced: EvaluationCase = {
    ...DESCRIBED,
    facts: {
      ...SUM.facts,
      provenance: {
        ...SUM.facts.provenance,
        confirmation: { method: 'reproduction', detail: 'Its check failed.' }
      }
    }
  }
  const cases = [reproduced, pull('fixed', 'merged'), pull('told', undefined)]
  const fixture = await open(cases)
  const reviewId = fixture.approve(
    behaviorPlan(cases, {
      runner: recorded(
        cases.flatMap((item) => [
          describing(item, 'a', []),
          describing(item, 'b', [], [claimed(`Changes ${item.facts.family}.`, 'conditional')])
        ])
      )
    })
  )
  await fixture.runs.advance(reviewId, () => true)
  const decided = decideClaims(fixture, reviewId, () => ({ correct: true, expectedIds: [] }))
  expect(decided).toBe(3)
  expect(fixture.results(reviewId).behavior).toMatchObject({
    defects: { reproduced: 1, 'later-fix': 1, unknown: 1 },
    categories: [{ category: 'other', cases: 3 }]
  })

  const known = fixture.judge(reviewId).cases.find(({ family }) => family === 'sum')
  fixture.cases.withdraw(known?.caseKey ?? '', 'owner', 'It holds a customer name.')
  expect(fixture.results(reviewId).behavior).toMatchObject({
    erasedCases: 1,
    records: { cases: { count: 2, of: 3 }, preparation: { measured: 2, missing: 1 } },
    categories: [
      { category: 'other', cases: 2, pairs: { count: 2, of: 2 } },
      {
        category: 'withdrawn',
        cases: 1,
        pairs: { count: 0, of: 1 },
        arms: [
          { completed: 0, incomplete: [{ reason: 'erased', count: 1 }] },
          { completed: 0, incomplete: [{ reason: 'erased', count: 1 }] }
        ]
      }
    ]
  })
})
