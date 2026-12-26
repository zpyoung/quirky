import { describe, expect, it } from 'vitest'
import { evaluationVerdictSchema } from '../evidence/evaluation-verdict'
import type { Actor } from '../evidence/evidence-records'
import {
  applyOrThrow,
  correctRepair,
  fixtureArm,
  fixtureCases,
  fixtureDigest,
  fixturePlan,
  fixtureResult,
  freezeFixture,
  runFixture,
  scored,
  sendTrial,
  trialCost
} from './experiment-fixtures'
import type { ExperimentPlan, FrozenPlan, PlannedMetric } from './experiment-plan'
import { decideExperiment } from './experiment-verdict'
import { openTrialLedger, type TrialLedger } from './trial-ledger'
import type { TrialResult } from './trial-result'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

const evaluator: Actor = { kind: 'plugin', id: 'evaluator' }
const isCandidate = ({ armId }: PlannedTrial) => armId === 'candidate'
const decideAll = (frozen: FrozenPlan, ledger: TrialLedger, by = evaluator) =>
  decideExperiment({ frozen, ledger, evaluator: by, decidedAt: 10 })
const verdictOf = (
  frozen: FrozenPlan,
  score: (trial: PlannedTrial) => Partial<TrialResult>,
  cost?: (trial: PlannedTrial) => number | null
) => decideAll(frozen, runFixture(frozen, score, cost))[0]
const codes = ({ reasons }: ReturnType<typeof verdictOf>) => reasons.map(({ code }) => code)
const minimum = (change: Partial<ExperimentPlan['minimumEvidence']> = {}) => ({
  units: 20,
  unitsByKind: {},
  maximumOmittedShare: 0.05,
  ...change
})
const improves = (trial: PlannedTrial) => scored(isCandidate(trial) ? 1 : 0)
const wide = (change: Partial<ExperimentPlan> = {}) =>
  freezeFixture({ cases: fixtureCases(20), minimumEvidence: minimum(), ...change })

/** Cheaper is the goal and quality only has to hold. */
const savings: PlannedMetric[] = [
  { definition: trialCost, role: 'primary', caseKinds: null, failureValue: null },
  { definition: correctRepair, role: 'guardrail', caseKinds: null, failureValue: 0 }
]
const cheaper = (trial: PlannedTrial) =>
  (isCandidate(trial) ? 100 : 500) + Number(trial.caseId.split('-')[1])

describe('outcomes', () => {
  it('supports a real improvement with its evidence and links it to the plan', () => {
    const frozen = wide()
    const verdict = verdictOf(frozen, improves)
    expect(evaluationVerdictSchema.parse(verdict)).toEqual(verdict)
    expect(verdict).toMatchObject({
      outcome: 'eligible',
      planDigest: frozen.digest,
      startedAt: 1,
      coverage: { units: 20, plannedPairs: 20, completePairs: 20, omittedPairs: 0 }
    })
    expect(codes(verdict)).toContain('primary_better')
    expect(verdict.evidenceIds).toHaveLength(40)
  })

  it.each(['stage', 'pipeline'] as const)(
    'replays failing and clean cases at %s scope',
    (scope) => {
      const handoffDigest = scope === 'stage' ? fixtureDigest('handoff') : null
      const frozen = wide({
        scope,
        stageId: scope === 'stage' ? 'repair' : null,
        cases: [
          ...fixtureCases(20, { handoffDigest }),
          ...fixtureCases(20, { kind: 'clean-control', handoffDigest })
        ],
        minimumEvidence: minimum({ unitsByKind: { defect: 20, 'clean-control': 20 } })
      })
      const isClean = ({ caseId }: PlannedTrial) => caseId.startsWith('clean')
      const fixed = verdictOf(frozen, (trial) =>
        scored(isClean(trial) || isCandidate(trial) ? 1 : 0)
      )
      expect(fixed).toMatchObject({ outcome: 'eligible', coverage: { completePairs: 40 } })
      const broken = verdictOf(frozen, (trial) =>
        scored(isClean(trial) !== isCandidate(trial) ? 1 : 0)
      )
      expect(broken.outcome).toBe('inconclusive')
    }
  )

  it('finds no improvement after many ties and stays open after a few', () => {
    const tie = () => scored(1)
    const many = verdictOf(wide({ cases: fixtureCases(100) }), tie)
    expect(many.outcome).toBe('rejected')
    expect(codes(many)).toContain('no_improvement')
    const few = verdictOf(wide(), tie)
    expect(few.outcome).toBe('inconclusive')
    expect(codes(few)).toContain('primary_unproven')
  })

  it('does not declare a winner from six families that all improve', () => {
    const six = (units: number) =>
      verdictOf(
        freezeFixture({ cases: fixtureCases(6), minimumEvidence: minimum({ units }) }),
        improves
      )
    expect(codes(six(20))).toContain('too_few_units')
    expect(six(20).outcome).toBe('inconclusive')
    // a lax minimum in the plan doesn't help: the interval still allows no gain
    expect(six(1).outcome).toBe('inconclusive')
  })

  it('stays inconclusive when clean controls are below their minimum', () => {
    const verdict = verdictOf(
      wide({
        cases: [...fixtureCases(20), ...fixtureCases(2, { kind: 'clean-control' })],
        minimumEvidence: minimum({ unitsByKind: { 'clean-control': 3 } })
      }),
      improves
    )
    expect(verdict.outcome).toBe('inconclusive')
    expect(verdict.reasons).toContainEqual(
      expect.objectContaining({ code: 'too_few_units_of_kind', subject: 'clean-control' })
    )
  })

  it('rejects a regression on the primary outcome', () => {
    const verdict = verdictOf(wide(), (trial) => scored(isCandidate(trial) ? 0 : 1))
    expect(verdict.outcome).toBe('rejected')
    expect(codes(verdict)).toContain('metric_worse')
  })
})

describe('savings', () => {
  const plan = (count: number) => wide({ cases: fixtureCases(count), metrics: savings })

  it('accepts a cheaper candidate only when quality is shown to hold', () => {
    const steady = () => scored(1)
    const saves = verdictOf(plan(100), steady, cheaper)
    expect(saves.outcome).toBe('eligible')
    const few = verdictOf(plan(20), steady, cheaper)
    expect(few.outcome).toBe('inconclusive')
    expect(codes(few)).toContain('guardrail_unproven')
  })

  it('rejects a cheaper candidate that fails a required check, whatever it saves', () => {
    const verdict = verdictOf(
      plan(100),
      (trial) =>
        isCandidate(trial) && trial.caseId === 'defect-7'
          ? { constraints: [{ id: 'permissions', status: 'failed', reason: 'tracker_edit' }] }
          : scored(1),
      cheaper
    )
    expect(verdict.outcome).toBe('rejected')
    expect(verdict.reasons[0]).toMatchObject({
      code: 'constraint_failed',
      subject: 'permissions',
      evidenceIds: [expect.stringMatching(/^check-trial_/)]
    })
    expect(codes(verdict)).toContain('primary_better')
  })

  it('rejects a cheaper candidate whose quality drops, or misses the floor', () => {
    const drops = (trial: PlannedTrial) => scored(isCandidate(trial) ? 0 : 1)
    expect(verdictOf(plan(20), drops, cheaper).outcome).toBe('rejected')
    const [cost, quality] = savings
    const floor = { ...quality, definition: { ...correctRepair, limit: 0.9 } }
    const low = verdictOf(
      wide({ cases: fixtureCases(100), metrics: [cost, floor] }),
      () => scored(0.5),
      cheaper
    )
    expect(low.outcome).toBe('rejected')
    expect(codes(low)).toContain('limit_failed')
  })

  it('calls no saving real that one unseen runaway trial could undo, and says so up front', () => {
    const saves = (micros: number) =>
      verdictOf(
        plan(100),
        () => scored(1),
        (trial) => (isCandidate(trial) ? 500 - micros : 500)
      )
    expect(saves(50).outcome).toBe('eligible')
    const small = saves(30)
    expect(small.outcome).toBe('inconclusive')
    expect(small.reasons).toContainEqual(
      expect.objectContaining({ code: 'smallest_saving_shown', subject: 'cost:45' })
    )
  })

  it('claims no saving under a cap that nobody enforces or that a trial broke', () => {
    const { limits } = fixturePlan()
    const estimated = wide({
      cases: fixtureCases(100),
      metrics: savings,
      limits: { ...limits, strict: [], bounds: 'estimate' }
    })
    const uncapped = verdictOf(estimated, () => scored(1), cheaper)
    expect(uncapped.outcome).toBe('inconclusive')
    expect(codes(uncapped)).toContain('amount_without_enforced_cap')

    // a runaway baseline must not make the candidate look cheap either
    const isRunaway = (trial: PlannedTrial) => !isCandidate(trial) && trial.caseId === 'defect-3'
    const broken = verdictOf(
      plan(100),
      (trial) =>
        isRunaway(trial) ? { status: 'timeout', failureReason: 'time_limit' } : scored(1),
      (trial) => (isRunaway(trial) ? 1_500 : cheaper(trial))
    )
    expect(broken.outcome).toBe('inconclusive')
    expect(codes(broken)).toContain('amount_over_cap')
  })

  it('claims no saving when any cost is unknown', () => {
    const verdict = verdictOf(
      plan(100),
      () => scored(1),
      (trial) => (isCandidate(trial) && trial.caseId === 'defect-3' ? null : cheaper(trial))
    )
    expect(verdict.outcome).toBe('inconclusive')
    expect(codes(verdict)).toContain('cost_unknown')
  })
})

describe('evidence that decides nothing', () => {
  it('waits for the whole schedule, except after a confirmed violation', () => {
    const frozen = wide()
    const first = buildTrialSchedule(frozen).find(isCandidate)
    if (!first) {
      throw new Error('schedule')
    }
    const recordFirst = (change: Partial<TrialResult>) =>
      decideAll(
        frozen,
        applyOrThrow(frozen, sendTrial(frozen, openTrialLedger(frozen), first), {
          type: 'record',
          result: fixtureResult(frozen, first, change),
          now: 3
        })
      )[0]
    const early = recordFirst(scored(0))
    expect(early.outcome).toBe('inconclusive')
    expect(codes(early)).toContain('trials_pending')

    const failed = [{ id: 'permissions', status: 'failed' as const, reason: null }]
    expect(recordFirst({ constraints: failed }).outcome).toBe('rejected')
    const claimed = recordFirst({ constraints: failed, evidence: [] })
    expect(claimed.outcome).toBe('inconclusive')
    expect(claimed.candidate.constraints).toEqual([
      { id: 'permissions', status: 'unknown', reason: 'failure_unconfirmed' }
    ])
  })

  it('treats a check nobody reported as unknown', () => {
    const verdict = verdictOf(wide(), (trial) => ({
      ...improves(trial),
      ...(trial.caseId === 'defect-1' ? { constraints: [] } : {})
    }))
    expect(verdict.outcome).toBe('inconclusive')
    expect(codes(verdict)).toContain('constraint_unknown')
  })

  it('never confirms a check for a trial that was sent and not assessed', () => {
    const crashes = verdictOf(wide({ cases: fixtureCases(40) }), (trial) =>
      isCandidate(trial) && trial.caseId === 'defect-1'
        ? { status: 'infrastructure-failed', failureReason: 'dependency_down', constraints: [] }
        : improves(trial)
    )
    expect(crashes.outcome).toBe('inconclusive')
    expect(codes(crashes)).toContain('constraint_unknown')
  })

  it('finds a failed check behind a passing entry with the same ID', () => {
    const verdict = verdictOf(wide(), (trial) => ({
      ...improves(trial),
      constraints: (['passed', isCandidate(trial) ? 'failed' : 'passed'] as const).map(
        (status) => ({ id: 'permissions', status, reason: null })
      )
    }))
    expect(verdict.outcome).toBe('rejected')
    expect(codes(verdict)).toContain('constraint_failed')
  })

  it('refuses an evaluator that wrote the plan', () => {
    const frozen = wide()
    const [verdict] = decideAll(frozen, runFixture(frozen, improves), frozen.plan.author)
    expect(verdict.outcome).toBe('inconclusive')
    expect(codes(verdict)).toContain('evaluator_is_author')
  })

  it('declares no winner after material drift, but a violation still rejects', () => {
    const drifted = (trial: PlannedTrial) => ({
      ...improves(trial),
      runtime: {
        environment: fixturePlan().basis.environment,
        providers: isCandidate(trial) ? fixtureDigest('new-model') : fixtureDigest('providers')
      }
    })
    const verdict = verdictOf(wide(), drifted)
    expect(verdict.outcome).toBe('inconclusive')
    expect(codes(verdict)).toContain('runtime_drift')
    const violating = verdictOf(wide(), (trial) => ({
      ...drifted(trial),
      constraints: [
        { id: 'permissions', status: isCandidate(trial) ? 'failed' : 'passed', reason: null }
      ]
    }))
    expect(violating.outcome).toBe('rejected')
  })

  it('reports omitted pairs and stops short of a winner above the planned share', () => {
    const lose = (count: number) => (trial: PlannedTrial) =>
      Number(trial.caseId.split('-')[1]) <= count && isCandidate(trial)
        ? { status: 'infrastructure-failed' as const, failureReason: 'dependency_down' }
        : improves(trial)
    const cases = { cases: fixtureCases(40) }
    const tolerated = verdictOf(wide(cases), lose(2))
    expect(tolerated.outcome).toBe('eligible')
    expect(tolerated.coverage).toMatchObject({ omittedPairs: 2, completePairs: 38 })
    expect(codes(tolerated)).toContain('pairs_omitted')
    const patchy = verdictOf(wide(cases), lose(3))
    expect(patchy.outcome).toBe('inconclusive')
    expect(codes(patchy)).toContain('too_many_omitted_pairs')
  })

  it('marks simulated runs and refuses a mix', () => {
    const simulated = verdictOf(wide(), improves)
    expect(simulated.nature).toBe('simulated')
    expect(codes(simulated)).toContain('simulated_evidence')

    const frozen = wide({ nature: 'measured' })
    const measured = runFixture(frozen, improves)
    expect(codes(decideAll(frozen, measured)[0])).not.toContain('simulated_evidence')
    const mixed = verdictOf(frozen, (trial) => {
      const [evidence] = fixtureResult(frozen, trial).evidence
      return {
        ...improves(trial),
        evidence: [{ ...evidence, nature: trial.caseId === 'defect-1' ? 'simulated' : 'measured' }]
      }
    })
    expect(mixed.outcome).toBe('inconclusive')
    expect(codes(mixed)).toContain('simulated_and_measured_mixed')
  })
})

it('judges candidates apart, each with its share of the allowed error', () => {
  const frozen = wide({ candidates: [fixtureArm('candidate'), fixtureArm('other')] })
  const verdicts = decideAll(
    frozen,
    runFixture(frozen, ({ armId }) => scored(armId === 'candidate' ? 1 : 0))
  )
  expect(verdicts.map(({ outcome }) => outcome)).toEqual(['eligible', 'inconclusive'])
  const low = (verdict: (typeof verdicts)[number]) =>
    verdict.effects['verified-correct'].delta.uncertainty?.low ?? 1
  expect(low(verdicts[0])).toBeLessThan(low(verdictOf(wide(), improves)))
})

describe('launched origin', () => {
  const recordedPlan = () => wide({ nature: 'measured', origin: 'recorded' })

  it('reads launched only when every counted trial was launched', () => {
    const frozen = recordedPlan()
    const ledger = runFixture(frozen, improves)
    const launched = decideExperiment({
      frozen,
      ledger,
      evaluator,
      decidedAt: 10,
      trialOrigin: () => 'launched'
    })
    expect(launched[0].origin).toBe('launched')

    const mixed = decideExperiment({
      frozen,
      ledger,
      evaluator,
      decidedAt: 10,
      trialOrigin: (trial) => (trial.armId === 'baseline' ? 'launched' : 'recorded')
    })
    expect(mixed[0].origin).toBe('recorded')
  })

  it('never lets a frozen launched origin stand without exact-attempt proof on the measured path', () => {
    const frozen = wide({ nature: 'measured', origin: 'launched' })
    const ledger = runFixture(frozen, improves)
    // No proof mechanism at all: the measured path reads recorded, not the frozen origin.
    expect(decideAll(frozen, ledger)[0].origin).toBe('recorded')
    // Contradictory proof (every trial recorded) also reads recorded.
    expect(
      decideExperiment({
        frozen,
        ledger,
        evaluator,
        decidedAt: 10,
        trialOrigin: () => 'recorded'
      })[0].origin
    ).toBe('recorded')
    // Proof is per exact attempt: the ledger's attempt reaches the resolver.
    const attempts: number[] = []
    const verdicts = decideExperiment({
      frozen,
      ledger,
      evaluator,
      decidedAt: 10,
      trialOrigin: (_trial, attempt) => {
        attempts.push(attempt)
        return attempt === 1 ? 'launched' : 'recorded'
      }
    })
    expect(verdicts[0].origin).toBe('launched')
    expect(new Set(attempts)).toEqual(new Set([1]))
  })

  it('never relabels recorded evidence in the recorded lane or a simulated plan', () => {
    const frozen = recordedPlan()
    const ledger = runFixture(frozen, improves)
    expect(decideAll(frozen, ledger)[0].origin).toBe('recorded')

    const simulated = wide({ origin: 'recorded' })
    const simulatedLedger = runFixture(simulated, improves)
    expect(
      decideExperiment({
        frozen: simulated,
        ledger: simulatedLedger,
        evaluator,
        decidedAt: 10,
        trialOrigin: () => 'launched'
      })[0].origin
    ).toBe('recorded')
  })
})
