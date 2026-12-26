import { describe, expect, it } from 'vitest'
import {
  assembleArm,
  assembleRunRecords,
  notRun,
  timedOut,
  verdict,
  verified
} from './assembled-run-records.mjs'
import { readRunRecordsExport } from './run-records-v1.ts'
import { buildReport, formatReport } from './run-report.mjs'

function reportOn(...arms) {
  const reading = readRunRecordsExport(assembleRunRecords(arms))
  expect(reading.problems).toBeUndefined()
  return buildReport(reading.export)
}

const control = (outcomeOf = () => verified(), changes = {}) =>
  assembleArm('stock', 'control', outcomeOf, changes)
const comparator = (outcomeOf = () => verified(), changes = {}) =>
  assembleArm('other', 'comparator', outcomeOf, changes)
const eachTask = (first, second) => (taskId) => (taskId === 'first' ? first : second)

describe('denominators', () => {
  it('leaves the control alone when a comparator is missing', () => {
    const controlRun = control(eachTask(verified(), timedOut))
    const alone = reportOn(controlRun)
    const withMissing = reportOn(
      controlRun,
      comparator(() => notRun('unavailable', 'adapter-missing'))
    )
    expect(withMissing.arms[0]).toEqual(alone.arms[0])
    expect(withMissing.arms[1]).toMatchObject({
      planned: 2,
      scored: 0,
      statuses: { unavailable: 2 },
      verifiedCompletion: { numerator: 0, denominator: 0, rate: null }
    })
    expect(withMissing.comparisons).toEqual([
      expect.objectContaining({ cohort: 'not-comparable', why: 'no-scored-attempts', pairs: null })
    ])
  })

  it('counts a timed-out attempt against its arm but not a canceled one', () => {
    const [slow] = reportOn(control(eachTask(verified(), timedOut))).arms
    expect(slow.statuses).toEqual({ completed: 1, 'timed-out': 1 })
    expect(slow.verifiedCompletion).toEqual({ numerator: 1, denominator: 2, rate: 0.5 })

    const canceled = notRun('canceled', 'cost-ceiling')
    const [stopped] = reportOn(control(eachTask(verified(), canceled))).arms
    expect(stopped.statuses).toEqual({ canceled: 1, completed: 1 })
    expect(stopped.verifiedCompletion).toEqual({ numerator: 1, denominator: 1, rate: 1 })
  })

  it('formats an arm that never ran', () => {
    const text = formatReport(reportOn(control(() => notRun('unavailable', 'binary-missing'))))
    expect(text).toContain('none of 0')
    expect(text).not.toMatch(/NaN|Infinity|undefined/)
  })
  it('never compares an arm with itself or its equal configuration', () => {
    const value = assembleRunRecords([control(), comparator()])
    value.arms[1] = {
      ...value.arms[1],
      configuration: value.arms[0].configuration,
      configurationDigest: value.arms[0].configurationDigest
    }
    expect(buildReport(value).comparisons).toEqual([
      expect.objectContaining({ cohort: 'not-comparable', why: 'same-configuration', pairs: null })
    ])
  })

  it('formats a report with no complete arm instead of failing', () => {
    const value = assembleRunRecords([control()])
    const text = formatReport(
      buildReport({
        corpus: value.corpus,
        run: value.run,
        arms: value.arms,
        records: [],
        withheld: { arms: [], records: value.records.map(({ armId }) => ({ armId })) }
      })
    )
    expect(text).toContain('No arm has a complete copy')
    expect(text).not.toMatch(/NaN|Infinity|undefined/)
  })
})

describe('results', () => {
  it('tells first-pass success from completion after a follow-up', () => {
    const helped = verified({
      firstPass: verdict({ acceptance: 0 }),
      interventions: { followUps: 1, humanRequests: 2 }
    })
    const [arm] = reportOn(control(eachTask(helped, verified()))).arms
    expect(arm.firstPassSuccess.numerator).toBe(1)
    expect(arm.verifiedCompletion.numerator).toBe(2)
    expect(arm.interventions).toEqual({ followUps: 1, humanRequests: 2, attemptsWithAny: 1 })
  })

  it('counts work that broke something as a regression', () => {
    const broken = verified({ reason: 'regression-failed', final: verdict({ regression: 1 }) })
    const unfinished = verified({ reason: 'acceptance-failed', final: verdict({ acceptance: 1 }) })
    const [arm] = reportOn(control(eachTask(broken, unfinished))).arms
    expect(arm.regressions).toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
  })

  it('charges failed attempts to the successes and flags an incomplete cost', () => {
    const [arm] = reportOn(control(eachTask(verified(), timedOut))).arms
    expect(arm.costPerSuccess).toMatchObject({
      micros: 1_500_000,
      successes: 1,
      attemptsWithoutWholeCost: 1
    })
  })

  it('has no cost per success without a success', () => {
    const [arm] = reportOn(control(() => timedOut)).arms
    expect(arm.costPerSuccess).toMatchObject({ micros: null, missing: 'no-verified-attempt' })
  })
})

describe('comparisons', () => {
  const cohort = (arm, stock = control()) => {
    const { cohort: name, why } = reportOn(stock, arm).comparisons[0]
    return [name, why]
  }
  const served =
    (...modelsServed) =>
    () =>
      verified({ modelsServed })

  it('matches one model across providers and dated names', () => {
    expect(cohort(comparator(served('model-a-20260101'), { model: 'model-a' }))).toEqual([
      'model-matched',
      'confirmed'
    ])
  })

  it('does not take a sibling with a longer name for the chosen model', () => {
    for (const sibling of ['model-a-mini', 'model-a-2', 'model-a5', 'model']) {
      expect(cohort(comparator(served(sibling)))).toEqual(['mixed-model', 'another-model-answered'])
    }
  })

  it('keeps two dated releases of one model apart', () => {
    expect(
      cohort(comparator(served('model-a-2026-01-01')), control(served('model-a-2025-01-01')))
    ).toEqual(['mixed-model', 'different-releases-answered'])
  })

  it('says when a harness did not report its model', () => {
    expect(cohort(comparator(served()))).toEqual(['model-matched', 'model-not-reported'])
  })

  it('keeps other models, efforts and helper models apart', () => {
    expect(cohort(comparator(served('model-b'), { model: 'model-b' }))).toEqual([
      'mixed-model',
      'different-model'
    ])
    expect(cohort(comparator(served('model-a'), { effort: 'low' }))).toEqual([
      'mixed-model',
      'different-effort'
    ])
    expect(cohort(comparator(served('model-a', 'small-helper')))).toEqual([
      'mixed-model',
      'another-model-answered'
    ])
  })

  it('never compares scripted replies with a live arm', () => {
    const scripted = control(undefined, { evidence: 'synthetic' })
    expect(cohort(comparator(), scripted)).toEqual(['not-comparable', 'different-evidence'])
    expect(formatReport(reportOn(scripted))).toContain('nothing about agent quality')
  })

  it('pairs only the attempts both arms were scored on', () => {
    const failed = verified({ reason: 'acceptance-failed', final: verdict({ acceptance: 0 }) })
    const report = reportOn(
      control(),
      comparator(eachTask(failed, notRun('canceled', 'cost-ceiling')))
    )
    expect(report.comparisons[0].pairs).toEqual({
      both: 0,
      controlOnly: 1,
      comparatorOnly: 0,
      neither: 0,
      total: 1
    })
    expect(report.arms[0].scored).toBe(2)
  })
})
