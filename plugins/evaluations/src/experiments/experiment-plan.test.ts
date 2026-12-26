import { describe, expect, it } from 'vitest'
import {
  correctRepair,
  fixtureArm,
  fixtureCases,
  fixtureDigest,
  fixturePlan,
  freezeFixture,
  trialCost
} from './experiment-fixtures'
import {
  freezeExperimentPlan,
  reopenFrozenPlan,
  type ExperimentArm,
  type ExperimentPlan
} from './experiment-plan'
import { buildTrialSchedule } from './trial-schedule'

const refusals = (change: Partial<ExperimentPlan>): string[] => {
  const result = freezeExperimentPlan(fixturePlan(change))
  return result.ok ? [] : result.reasons.map(({ code, subject }) => `${code}:${subject}`)
}
const basis = (change: Partial<ExperimentPlan['basis']>) => ({ ...fixturePlan().basis, ...change })
const limits = (change: Partial<ExperimentPlan['limits']>) => ({
  ...fixturePlan().limits,
  ...change
})
const strategyArm = (strategy: 'persistent' | 'fresh' | 'adaptive', definition = 'shared') =>
  fixtureArm(strategy, {
    strategy,
    candidate: {
      id: strategy,
      configuration: {
        definition: { id: definition, revision: 1, digest: fixtureDigest(definition) },
        contextPolicy: { id: strategy, revision: 1, digest: fixtureDigest(strategy) }
      },
      parentDigest: fixtureDigest('parent'),
      capabilities: []
    }
  })

describe('freezing', () => {
  it('makes any change another experiment and refuses an edited plan', () => {
    const { plan, digest } = freezeFixture()
    expect(freezeFixture({ seed: 'seed-2' }).digest).not.toBe(digest)
    expect(reopenFrozenPlan(structuredClone(plan), digest)).toMatchObject({ ok: true })
    expect(reopenFrozenPlan({ ...plan, repetitions: 2 }, digest)).toMatchObject({
      ok: false,
      reasons: [{ code: 'plan_changed' }]
    })
  })

  it('names the missing cap', () => {
    const { perArm, ...rest } = fixturePlan().limits
    const { costMicros: _, ...uncapped } = perArm
    const result = freezeExperimentPlan({
      ...fixturePlan(),
      limits: { ...rest, perArm: uncapped }
    })
    expect(result).toMatchObject({
      ok: false,
      reasons: [{ code: 'plan_malformed', subject: 'limits.perArm.costMicros' }]
    })
  })

  it('needs the pinned handoff at stage scope and refuses it at pipeline scope', () => {
    const pinned = fixtureCases(1, { handoffDigest: fixtureDigest('handoff') })
    expect(refusals({ scope: 'stage', stageId: 'repair', cases: pinned })).toEqual([])
    expect(refusals({ scope: 'stage', stageId: 'repair', cases: fixtureCases(1) })).toEqual([
      'handoff_missing:defect-1'
    ])
    expect(refusals({ cases: pinned })).toEqual(['handoff_unexpected:defect-1'])
  })

  it('refuses evidence nobody could compare or that was already seen', () => {
    expect(refusals({ basis: basis({ providers: null, dataset: null }) })).toEqual([
      'basis_unrecorded:dataset',
      'basis_unrecorded:providers'
    ])
    expect(refusals({ basis: basis({ partition: 'live' }) })).toEqual([
      'partition_not_replayable:live'
    ])
    expect(
      refusals({
        basis: basis({ partition: 'holdout' }),
        candidates: [fixtureArm('one'), fixtureArm('two')]
      })
    ).toEqual(['holdout_needs_one_candidate:null', 'holdout_needs_shortlist:null'])
  })

  it('takes the resource limits from the plan, whoever states them', () => {
    const { resourceLimits } = freezeFixture().plan.basis
    expect(refusals({ basis: basis({ resourceLimits }) })).toEqual([])
    expect(refusals({ basis: basis({ resourceLimits: fixtureDigest('limits') }) })).toEqual([
      'resource_limits_mismatch:null'
    ])
    const digests = [
      limits({ perTrial: { costMicros: 900, activeMs: 10_000 } }),
      limits({ perTrial: { costMicros: 1_000, activeMs: 11_000 } })
    ].map((changed) => freezeFixture({ limits: changed }).plan.basis.resourceLimits)
    const others = [{ trialTimeoutMs: 9_000 }, { maximumRepairs: 4 }].map(
      (change) => freezeFixture(change).plan.basis.resourceLimits
    )
    expect(new Set([resourceLimits, ...digests, ...others]).size).toBe(5)
    // what the whole experiment may use doesn't change what one trial could do
    expect(freezeFixture({ repetitions: 2 }).plan.basis.resourceLimits).toBe(resourceLimits)
  })

  it('refuses cases that would inflate or bias the sample', () => {
    const [first, second] = fixtureCases(2)
    const outside = { ...second, cohort: { ...second.cohort, risk: null } }
    expect(refusals({ cases: [first, outside] })).toEqual(['case_outside_cohort:defect-2'])
    expect(refusals({ cases: [first, { ...second, contentDigest: first.contentDigest }] })).toEqual(
      [`case_content_repeated:${first.contentDigest}`]
    )
    const mixed = basis({ cohort: { ...first.cohort, risk: 'mixed' } })
    expect(refusals({ basis: mixed, cases: [first, outside] })).toEqual([])
  })

  it('needs a quality guardrail for savings and the worst score for a failed trial', () => {
    const cost = { definition: trialCost, caseKinds: null, failureValue: null }
    const quality = { definition: correctRepair, caseKinds: null, failureValue: 1 }
    expect(refusals({ metrics: [{ ...cost, role: 'primary' }] })).toEqual([
      'case_kind_without_quality_metric:defect'
    ])
    expect(refusals({ metrics: [{ ...quality, role: 'primary' }] })).toEqual([
      'failure_value_not_worst:verified-correct'
    ])
    // under an enforced cap the worst time is the cap, so a failed trial can't look quick
    const time = { ...trialCost, id: 'time', unit: 'ms', category: 'latency' as const }
    const scoring = (failureValue: number): ExperimentPlan['metrics'] => [
      { ...quality, failureValue: 0, role: 'primary' },
      { definition: time, caseKinds: null, role: 'guardrail', failureValue }
    ]
    expect(refusals({ metrics: scoring(0) })).toEqual(['failure_value_not_worst:time'])
    expect(refusals({ metrics: scoring(10_000) })).toEqual([])
  })

  it('leaves no case without a quality metric that can block a cheaper or narrower win', () => {
    const cases = [...fixtureCases(2), ...fixtureCases(1, { kind: 'clean-control' })]
    const quality = { definition: correctRepair, caseKinds: ['clean-control'], failureValue: 0 }
    const cost = { definition: trialCost, caseKinds: null, failureValue: null }
    expect(
      refusals({
        cases,
        metrics: [
          { ...cost, role: 'primary' },
          { ...quality, role: 'guardrail' }
        ]
      })
    ).toEqual(['case_kind_without_quality_metric:defect'])
    const lax = { ...quality, caseKinds: null, definition: { ...correctRepair, tolerance: 1 } }
    expect(
      refusals({
        metrics: [
          { ...cost, role: 'primary' },
          { ...lax, role: 'guardrail' }
        ]
      })
    ).toEqual(['tolerance_covers_range:verified-correct'])
  })

  it('refuses rules the shared comparison cannot read, before any trial is paid for', () => {
    expect(refusals({ constraints: ['permissions', 'permissions'] })).toEqual([
      'comparison_unreadable:malformed_comparison'
    ])
  })

  it('refuses a plan with more trials than the ledger can follow', () => {
    expect(refusals({ cases: fixtureCases(400) })).toEqual([])
    expect(refusals({ cases: fixtureCases(401) })).toEqual(['too_many_trials:802'])
  })

  it('keeps context the only variable between repair strategies', () => {
    const baseline = strategyArm('persistent')
    expect(refusals({ baseline, candidates: [strategyArm('fresh')] })).toEqual([])
    expect(refusals({ baseline, candidates: [strategyArm('fresh', 'other-model')] })).toEqual([
      'repair_changes_more_than_context:fresh'
    ])
    expect(refusals({ baseline: strategyArm('fresh'), candidates: [baseline] })).toEqual([
      'baseline_not_persistent:fresh'
    ])
    expect(refusals({ candidates: [fixtureArm('baseline')] })).toEqual([
      'arm_repeated:baseline',
      'arm_configuration_repeated:baseline'
    ])
  })

  it('binds an adaptive policy and matches every other setting of a repair', () => {
    const baseline = strategyArm('persistent')
    const adaptive = (id: string, policy: string | null) => ({
      ...strategyArm('adaptive'),
      armId: id,
      candidate: {
        ...strategyArm('adaptive').candidate,
        id,
        configuration: {
          definition: { id: 'shared', revision: 1, digest: fixtureDigest('shared') },
          contextPolicy:
            policy === null ? null : { id: policy, revision: 1, digest: fixtureDigest(policy) }
        }
      }
    })
    expect(refusals({ baseline, candidates: [adaptive('adaptive', null)] })).toEqual([
      'adaptive_policy_unbound:adaptive'
    ])
    // Two distinct bound policies stay two arms; the same policy twice is one configuration.
    expect(
      refusals({
        baseline,
        candidates: [adaptive('first', 'policy-a'), adaptive('second', 'policy-b')]
      })
    ).toEqual([])
    expect(
      refusals({
        baseline,
        candidates: [adaptive('first', 'policy-a'), adaptive('second', 'policy-a')]
      })
    ).toEqual(['arm_configuration_repeated:second'])
    const changed = (change: {
      candidate?: Partial<ExperimentArm['candidate']>
      reviewerIds?: string[]
    }) => ({
      ...strategyArm('fresh'),
      ...change,
      candidate: { ...strategyArm('fresh').candidate, ...change.candidate }
    })
    expect(
      refusals({
        baseline,
        candidates: [changed({ candidate: { parentDigest: fixtureDigest('other-parent') } })]
      })
    ).toEqual(['repair_parent_changed:fresh'])
    expect(
      refusals({
        baseline,
        candidates: [changed({ candidate: { capabilities: ['tools:write'] } })]
      })
    ).toEqual(['repair_capabilities_changed:fresh'])
    expect(refusals({ baseline, candidates: [changed({ reviewerIds: ['reviewer-1'] })] })).toEqual([
      'repair_reviewers_changed:fresh'
    ])
  })

  it('refuses limits that could never fund a pair or be enforced', () => {
    const tight = limits({ finalReserve: { costMicros: 999_000, activeMs: 0 } })
    expect(refusals({ limits: tight })).toEqual(['limit_below_one_pair:costMicros'])
    expect(refusals({ limits: limits({ bounds: 'estimate' }) })).toEqual([
      'strict_limit_needs_enforced_bounds:null'
    ])
  })

  it('says up front that a small sample cannot prove the tolerance', () => {
    const advise = (count: number) =>
      freezeFixture({
        cases: fixtureCases(count),
        minimumEvidence: { units: 20, unitsByKind: {}, maximumOmittedShare: 0 }
      }).advisories.map(({ code }) => code)
    expect(advise(6)).toEqual(['underpowered', 'exploratory_sample'])
    expect(advise(86)).toEqual([])
  })
})

describe('schedule', () => {
  it('keeps pairs together, shuffles arm order and gives a restart the same IDs', () => {
    const change = { cases: fixtureCases(20), repetitions: 2 }
    const trials = buildTrialSchedule(freezeFixture(change))
    expect(buildTrialSchedule(freezeFixture(change))).toEqual(trials)
    expect(new Set(trials.map(({ operationId }) => operationId)).size).toBe(80)

    const pairs = Array.from({ length: 40 }, (_, index) => trials.slice(index * 2, index * 2 + 2))
    expect(
      pairs.every(([one, two]) => one.blockId === two.blockId && one.armId !== two.armId)
    ).toBe(true)
    expect(new Set(pairs.map(([one]) => one.armId)).size).toBe(2)
  })
})
