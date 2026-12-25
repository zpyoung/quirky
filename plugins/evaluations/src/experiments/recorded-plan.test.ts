import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import { conditionStatus, parseRecordedPlan, statedCondition } from './recorded-plan'
import { openRecordedFixture, planFile } from './recorded-experiment.fixture'
import { previewPlan } from './experiment-approval'
import { loadRecorded } from './attempt-recording'

const reasonsOf = (change: Record<string, unknown>) => {
  const parsed = parseRecordedPlan(planFile(change))
  return parsed.ok ? [] : parsed.reasons
}

it('refuses what attempts by a person can’t show, and says which part of the file it is', () => {
  expect(reasonsOf({})).toEqual([])
  expect(reasonsOf({ scope: 'stage' })).toEqual([decisionReason('scope_not_recordable', 'stage')])
  expect(reasonsOf({ purpose: 'qualification' })).toEqual([
    decisionReason('holdout_not_recordable', 'qualification')
  ])
  expect(reasonsOf({ risk: 'mixed' })).toEqual([decisionReason('cohort_mixed', 'mixed')])
  expect(reasonsOf({ nature: 'measured' })).toEqual([decisionReason('plan_malformed', 'nature')])
  expect(reasonsOf({ limits: { costMicros: 1, perArm: 2 } })).toEqual([
    decisionReason('plan_malformed', 'limits.perArm')
  ])
  expect(reasonsOf({ constraints: ['permissions'] })).toEqual([
    decisionReason('plan_malformed', 'constraints.0')
  ])
})

it('reads the example in the README', () => {
  const readme = readFileSync(resolve(import.meta.dirname, '../../README.md'), 'utf8')
  const [, example] = readme.match(/### The plan file[\s\S]*?```json\n([\s\S]*?)```/) ?? []
  expect(parseRecordedPlan(JSON.parse(example))).toMatchObject({ ok: true })
})

it('takes only cases of the class and risk it names, and only conditions that they can break', async () => {
  const { add, store } = await openRecordedFixture()
  const seen = (change: Record<string, unknown>) =>
    previewPlan(store, loadRecorded(store, add(change)).value, 1)
  expect(seen({})).toMatchObject({ cases: 2, families: 1, attempts: 4, reasons: [] })
  expect(seen({ risk: 'high' }).reasons).toEqual([decisionReason('no_matching_cases')])
  expect(seen({ constraints: ['check:wrong-name'] }).reasons).toEqual([
    decisionReason('constraint_not_judgeable', 'check:wrong-name')
  ])
  expect(seen({ constraints: ['check:right'] }).reasons).toEqual([])
})

it('never calls a condition met when nobody can tell', () => {
  const erased = { label: 'defect' as const, checks: null }
  expect(conditionStatus('check:right', erased, [])).toBe('unknown')
  expect(conditionStatus('check:right', { ...erased, checks: ['right'] }, [])).toBe('passed')
  expect(conditionStatus('check:right', { ...erased, checks: ['right'] }, ['right'])).toBe('failed')
  const control = { label: 'clean-control' as const, checks: ['right'] }
  expect(conditionStatus('clean-controls-pass', control, ['right'])).toBe('failed')
})

it('matches an environment by its words, not its spacing', () => {
  expect(statedCondition('environment', ' macOS  26 ')).toBe(
    statedCondition('environment', 'macOS 26')
  )
  expect(statedCondition('environment', 'macOS 26')).not.toBe(
    statedCondition('providers', 'macOS 26')
  )
})
