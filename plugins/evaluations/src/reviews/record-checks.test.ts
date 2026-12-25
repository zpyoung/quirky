import { afterEach, expect, it } from 'vitest'
import {
  addedFunctionRecord,
  behaviorPlan,
  behaviorSettings
} from '../contracts/behavior-comparison-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import { openComparisonFixture } from '../contracts/reviewer-comparison-fixture'
import type { EvaluationCase } from '../dataset/evaluation-case'
import type { BehaviorRecord } from './behavior-record'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open(item: EvaluationCase) {
  const fixture = await openComparisonFixture([[item, 'development']])
  cleanups.push(() => fixture.db.close())
  return fixture
}

const SUM = smallCase('sum', 'defect', 3)
const original = addedFunctionRecord(SUM)
const [added] = original.changes
const changed = (changes: Partial<BehaviorRecord['changes'][number]>): BehaviorRecord => ({
  ...original,
  changes: original.changes.map((item) => ({ ...item, ...changes }))
})
const named = (symbol: string) =>
  changed({ capability: { path: 'answer.js', symbol, surface: 'other' } })
const cited = (change: object) =>
  changed({
    after: added?.after && {
      ...added.after,
      citations: added.after.citations.map((citation) => ({ ...citation, ...change }))
    }
  })
const PATCHED: EvaluationCase = {
  ...SUM,
  participant: { ...SUM.participant, change: { kind: 'patch', patch: 'diff --git a/a b/a\n' } }
}
const [callSite] = original.changes.flatMap(({ after }) => after?.site ?? [])
const LONG = changed({
  tests: Array.from({ length: 2000 }, () => ({
    id: 'a'.repeat(32),
    path: 'answer.js',
    symbol: 'sum'
  }))
})

it.each<[string, EvaluationCase, BehaviorRecord | null, string]>([
  ['a case without files of its own', PATCHED, null, 'files_only'],
  ['a case without a record', SUM, null, 'records_missing'],
  [
    'a record about other text',
    SUM,
    cited({ contentDigest: 'a'.repeat(64) }),
    'records_dont_match'
  ],
  ['a citation beyond the end', SUM, cited({ range: [1, 0, 9, 0] }), 'records_dont_match'],
  ['a citation of the wrong side', SUM, cited({ side: 'before' }), 'records_dont_match'],
  ['a name that isn’t in the code', SUM, named('unsafeSum'), 'records_dont_match'],
  [
    'a file that isn’t in the code',
    SUM,
    changed({ capability: { path: 'secret.js', symbol: 'sum', surface: 'other' } }),
    'records_dont_match'
  ],
  ['a hidden test as a name', SUM, named('hidden.js'), 'records_quote_answers'],
  ['a defect spelled another way', SUM, named('@call>@WrongAnswer'), 'records_quote_answers'],
  [
    'an answer spread over the parts of a name',
    SUM,
    named('sum>wrong>@call>answer#2'),
    'records_quote_answers'
  ],
  [
    'an answer spread over an order',
    SUM,
    changed({ after: added?.after && { ...added.after, order: ['wrong', 'answer'] } }),
    'records_quote_answers'
  ],
  ['a record that fills the instructions', SUM, LONG, 'brief_too_long']
])('starts nothing for %s', async (_name, item, answer, reason) => {
  const fixture = await open(item)
  const settings = behaviorSettings([SUM])
  const entries = settings.records.entries.flatMap((entry) => (answer ? { ...entry, answer } : []))
  const plan = behaviorPlan([SUM], {
    behavior: { ...settings, records: { ...settings.records, entries } }
  })
  expect(() => fixture.approve(plan)).toThrow(
    expect.objectContaining({ reason, detail: item.facts.title })
  )
  expect(fixture.experiments.list()).toEqual([])
})

it('accepts the names that the comparison makes up for code without one', async () => {
  const fixture = await open(SUM)
  const settings = behaviorSettings([SUM])
  const names = ['sum>@call>@function#2', 'sum>@sum', 'default', 'unknown']
  const answer = changed({
    tests: names.map((symbol) => ({ id: 'a'.repeat(32), path: 'answer.js', symbol })),
    ...(callSite && { capability: { ...callSite, symbol: null } })
  })
  const entries = settings.records.entries.map((entry) => ({ ...entry, answer }))
  fixture.approve(
    behaviorPlan([SUM], { behavior: { ...settings, records: { ...settings.records, entries } } })
  )
  expect(fixture.experiments.list()).toHaveLength(1)
})
