import { describe, expect, it } from 'vitest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { configurationDigest, type ConfigurationRef } from '../evidence/evidence-records'
import type { ApprovedRoute, RouteRecord } from './approved-route'
import {
  approvedRoute,
  COHORT,
  configuration,
  COST,
  PRIOR,
  QUALITY,
  sha,
  START,
  verdictFor
} from './deployment-fixtures'
import {
  previewRoutes,
  selectRoute,
  type RoutingTask,
  type SelectionRule,
  type SelectorInput
} from './selection-rules'

const FAST = configuration('1', 'b')
const THOROUGH = configuration('2', 'b')
const UNAPPROVED = configuration('3', 'b')

const cohortOf = (taskClass: string | null, risk: string | null) => ({
  ...COHORT,
  taskClass,
  risk
})
const DOCS = cohortOf('documentation', 'low')
const CONCURRENCY = cohortOf('concurrency', 'high')
const MIGRATION = cohortOf('migration', 'high')

const task = (
  cohort: RoutingTask['cohort'],
  signals: RoutingTask['signals'] = []
): RoutingTask => ({
  taskId: 'task-1',
  cohort,
  signals,
  decidedAt: START
})
const verdict = (
  ref: ConfigurationRef,
  cohort: RoutingTask['cohort'],
  scores: { correct: number; cost: number },
  change: Partial<EvaluationVerdict> = {}
): EvaluationVerdict => {
  const base = verdictFor(ref, scores)
  return {
    ...base,
    id: `verdict-${ref.definition.digest[0]}`,
    basis: { ...base.basis, cohort },
    ...change
  }
}
const route = (
  ref: ConfigurationRef,
  cohort: RoutingTask['cohort'],
  scores: { correct: number; cost: number },
  change: Partial<RouteRecord> = {}
): ApprovedRoute => ({
  ...approvedRoute(),
  configuration: ref,
  cohort,
  deploymentId: `deployment-${ref.definition.digest[0]}`,
  verdict: verdict(ref, cohort, scores),
  observedRuns: 12,
  followUpMs: 1000,
  providers: ['provider-a'],
  mandatoryChecks: ['tests'],
  expiresAt: START + 1,
  ...change
})
const fast = (cohort: RoutingTask['cohort'], change: Partial<RouteRecord> = {}) =>
  route(FAST, cohort, { correct: 0.85, cost: 10 }, change)
const thorough = (cohort: RoutingTask['cohort'], change: Partial<RouteRecord> = {}) =>
  route(THOROUGH, cohort, { correct: 0.97, cost: 90 }, change)

const rule = (
  id: string,
  risk: string,
  floor: number,
  change: Partial<SelectionRule> = {}
): SelectionRule => ({
  version: 1,
  id,
  revision: 1,
  projectKey: COHORT.projectKey,
  when: { taskClasses: null, risks: [risk], signals: {} },
  targets: [FAST, THOROUGH, UNAPPROVED].map(configurationDigest),
  comparison: {
    metrics: [{ ...QUALITY, tolerance: 0.01, limit: floor }, COST],
    constraints: ['permissions'],
    order: ['cost', 'correct']
  },
  minimumUnits: 40,
  minimumFollowUpMs: 1000,
  expiresAt: START + 1,
  rollbackTarget: PRIOR,
  provenance: ['experiment-1'],
  ...change
})
const ordinary = rule('ordinary', 'low', 0.8)
const risky = rule('risky', 'high', 0.95)

const input = (change: Partial<SelectorInput> = {}): SelectorInput => ({
  rules: [ordinary, risky],
  routes: [DOCS, CONCURRENCY].flatMap((cohort) => [fast(cohort), thorough(cohort)]),
  fallback: route(
    PRIOR,
    cohortOf('mixed', 'mixed'),
    { correct: 0.8, cost: 100 },
    { verdict: null }
  ),
  userChoice: null,
  availableProviders: ['provider-a'],
  projectChecks: ['tests'],
  enabled: true,
  mode: 'apply',
  now: START,
  ...change
})
const only = (...routes: ApprovedRoute[]) => input({ routes })
const row = (decision: ReturnType<typeof selectRoute>, ref: ConfigurationRef) =>
  decision.considered.find((entry) => entry.configurationDigest === configurationDigest(ref))
const codes = (reasons: { code: string }[] = []) => reasons.map(({ code }) => code)

describe('four tasks and three options', () => {
  it('picks the cheap option for a documentation change and names the alternative', () => {
    const decision = selectRoute(task(DOCS), input())
    expect(decision).toMatchObject({
      kind: 'rule',
      apply: true,
      configuration: FAST,
      alternative: THOROUGH,
      rule: { id: 'ordinary', revision: 1 },
      rollbackTarget: PRIOR,
      evidenceIds: ['verdict-1', 'verdict-2']
    })
    expect(row(decision, THOROUGH)).toMatchObject({
      status: 'alternative',
      units: 60,
      reasons: [{ code: 'not_preferred' }]
    })
  })

  it('picks the thorough option for a risky concurrency fix, whatever the other saves', () => {
    const decision = selectRoute(task(CONCURRENCY), input())
    expect(decision.configuration).toEqual(THOROUGH)
    expect(row(decision, FAST)).toMatchObject({
      status: 'below-requirements',
      reasons: [{ code: 'limit_failed', subject: 'correct' }]
    })
  })

  it('uses the default for a migration without routes and for an unknown task', () => {
    const migration = selectRoute(task(MIGRATION), input())
    expect(migration).toMatchObject({ kind: 'default', configuration: PRIOR })
    expect(codes(migration.reasons)).toEqual(['no_eligible_route'])
    expect(selectRoute(task(cohortOf(null, 'low')), input())).toMatchObject({
      kind: 'default',
      reasons: [{ code: 'task_unknown' }]
    })
  })

  it('never lets a superior but unapproved candidate change the outcome', () => {
    const without = [ordinary, risky].map((entry) => ({
      ...entry,
      targets: entry.targets.slice(0, 2)
    }))
    for (const cohort of [DOCS, CONCURRENCY]) {
      const decision = selectRoute(task(cohort), input())
      expect(decision.configuration).toEqual(
        selectRoute(task(cohort), input({ rules: without })).configuration
      )
      expect(row(decision, UNAPPROVED)).toMatchObject({
        status: 'not-eligible',
        reasons: [{ code: 'not_approved' }]
      })
    }
  })

  it('gives the same answer in any order of rules and routes', () => {
    const { rules, routes } = input()
    expect(
      selectRoute(task(DOCS), input({ rules: rules.toReversed(), routes: routes.toReversed() }))
    ).toEqual(selectRoute(task(DOCS), input()))
  })
})

describe('evidence that does not count', () => {
  const base = verdict(FAST, DOCS, { correct: 0.99, cost: 1 })
  const measurements = base.candidate.measurements
  const withCost = (change: object) => ({
    ...base,
    candidate: {
      ...base.candidate,
      measurements: Object.fromEntries(
        Object.entries(measurements).map(([id, entry]) => [
          id,
          id === 'cost' ? { ...entry, ...change } : entry
        ])
      )
    }
  })
  it.each([
    ['no_paired_evidence', { verdict: null, observedRuns: 5000 }],
    ['follow_up_short', { followUpMs: 999 }],
    ['follow_up_unknown', { followUpMs: null }],
    ['too_few_units', { verdict: { ...base, coverage: { ...base.coverage, units: 39 } } }],
    ['verdict_inconclusive', { verdict: { ...base, outcome: 'inconclusive' } }],
    ['evidence_simulated', { verdict: { ...base, nature: 'simulated' } }],
    ['verdict_other_cohort', { verdict: verdict(FAST, CONCURRENCY, { correct: 1, cost: 1 }) }],
    ['metric_incomplete', { verdict: withCost({ value: null }) }],
    ['metric_incomplete', { verdict: withCost({ uncertainty: { low: 1, high: null } }) }],
    ['metric_incomplete', { verdict: withCost({ uncertainty: null }) }],
    ['route_withdrawn', { status: 'withdrawn' }],
    ['route_expired', { expiresAt: START }],
    ['provider_unavailable', { providers: ['provider-b'] }],
    ['project_check_missing', { mandatoryChecks: [] }]
  ] satisfies [string, Partial<RouteRecord>][])('excludes a route for %s', (code, change) => {
    const decision = selectRoute(task(DOCS), only(fast(DOCS, change), thorough(DOCS)))
    expect(decision.configuration).toEqual(THOROUGH)
    expect(row(decision, FAST)).toMatchObject({ status: 'not-eligible', reasons: [{ code }] })
  })

  it('does not rank results from different datasets, or a difference it can not support', () => {
    const elsewhere = {
      ...base,
      basis: { ...base.basis, dataset: { id: 'easier', revision: 1, digest: sha('9') } }
    }
    const mixed = selectRoute(task(DOCS), only(fast(DOCS, { verdict: elsewhere }), thorough(DOCS)))
    expect(mixed).toMatchObject({ kind: 'default', reasons: [{ code: 'results_not_comparable' }] })
    const vague = fast(DOCS, {
      verdict: withCost({ value: 80, uncertainty: { low: 10, high: 200 } })
    })
    expect(selectRoute(task(DOCS), only(vague, thorough(DOCS)))).toMatchObject({
      kind: 'default',
      reasons: [{ code: 'order_unresolved' }]
    })
  })
})

describe('rules', () => {
  it('uses the default when two matching rules disagree', () => {
    const second = rule('second', 'low', 0.9)
    const decision = selectRoute(task(DOCS), input({ rules: [ordinary, second] }))
    expect(decision).toMatchObject({ kind: 'default', configuration: PRIOR })
    expect(decision.reasons).toMatchObject([
      { code: 'rules_conflict', subject: 'ordinary' },
      { code: 'rules_conflict', subject: 'second' }
    ])
  })

  it('reads the newest revision only, and skips it once expired', () => {
    const newer = { ...ordinary, revision: 2, expiresAt: START }
    const decision = selectRoute(task(DOCS), input({ rules: [newer, ordinary] }))
    expect(codes(decision.reasons)).toEqual(['no_matching_rule', 'rule_expired'])
  })

  it('ignores a signal that was only known after the assignment', () => {
    const large = {
      ...ordinary,
      when: { ...ordinary.when, signals: { size: ['large'] } }
    }
    const at = (knownAt: number) =>
      selectRoute(
        task(DOCS, [{ name: 'size', value: 'large', knownAt }]),
        input({ rules: [large] })
      )
    expect(at(START).kind).toBe('rule')
    expect(codes(at(START + 1).reasons)).toEqual(['no_matching_rule', 'signal_after_decision'])
  })

  it('refuses a rule that has no quality floor', () => {
    const { comparison } = ordinary
    const loose = {
      ...ordinary,
      comparison: { ...comparison, metrics: [{ ...QUALITY, limit: null }, COST] }
    }
    expect(codes(selectRoute(task(DOCS), input({ rules: [loose] })).reasons)).toEqual([
      'rule_invalid',
      'quality_floor_missing'
    ])
  })
})

describe('who decides', () => {
  const choice = {
    configuration: UNAPPROVED,
    providers: ['provider-a'],
    mandatoryChecks: ['tests']
  }

  it("respects the user's choice, but not one that drops a project check", () => {
    expect(selectRoute(task(DOCS), input({ userChoice: choice, enabled: false }))).toMatchObject({
      kind: 'user-choice',
      apply: true,
      configuration: UNAPPROVED
    })
    const unsafe = { ...choice, mandatoryChecks: [] }
    expect(selectRoute(task(DOCS), input({ userChoice: unsafe }))).toMatchObject({
      kind: 'pause',
      configuration: null,
      reasons: [{ code: 'user_choice' }, { code: 'project_check_missing' }]
    })
  })

  it('only shows a recommendation until it is applied, and steps aside when disabled', () => {
    expect(selectRoute(task(DOCS), input({ mode: 'recommend' }))).toMatchObject({
      kind: 'rule',
      apply: false,
      configuration: FAST
    })
    expect(selectRoute(task(DOCS), input({ enabled: false }))).toMatchObject({
      kind: 'default',
      apply: false,
      reasons: [{ code: 'selector_disabled' }]
    })
  })

  it('pauses when neither a route nor the default is safe', () => {
    const decision = selectRoute(task(DOCS), input({ availableProviders: null }))
    expect(decision).toMatchObject({ kind: 'pause', configuration: null })
    expect(codes(decision.reasons)).toEqual(['no_eligible_route', 'provider_status_unknown'])
    expect(selectRoute(task(MIGRATION), input({ fallback: null })).kind).toBe('pause')
  })

  it('previews past tasks without applying anything', () => {
    const { decisions, byKind } = previewRoutes(
      [DOCS, CONCURRENCY, MIGRATION].map((cohort) => task(cohort)),
      input({ userChoice: choice })
    )
    expect(byKind).toEqual({ 'user-choice': 0, rule: 2, default: 1, pause: 0 })
    expect(decisions.some(({ apply }) => apply)).toBe(false)
  })
})
