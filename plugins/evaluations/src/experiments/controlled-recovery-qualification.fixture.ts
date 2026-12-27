import { canonicalDigest } from '../evidence/canonical-digest'
import { configurationDigest } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { freezeDeploymentPlan, type DeploymentPlanFile } from '../deployments/deployment-plan'
import { decideExperiment } from './experiment-verdict'
import { budgetParityOf } from './matched-recovery-report'
import { EVALUATOR } from './matched-recovery-runtime'
import { pairedEffects } from './paired-effects'
import { trialEvidence } from './trial-ledger'
import {
  BUGGY_ADD,
  FIXED_ADD,
  SHORTCUT_ADD,
  OBSERVE_POLICY,
  RECOVERY_CANDIDATE_POLICY,
  CONTROLLED_BASELINE_REF,
  CONTROLLED_CANDIDATE_REF,
  CONTROLLED_CONTEXT_POLICY,
  CONTROLLED_PROVIDERS_DIGEST,
  CONTROLLED_SCORING,
  CONTROLLED_SEED,
  answersOf,
  armOf,
  canaryOf,
  casesFor,
  cheaperMetrics,
  freezePlan,
  participantOf,
  qualityMetrics,
  refOf,
  ROOT_PARENT,
  type RepairPolicy,
  type ScenarioParts
} from './controlled-recovery-fixtures.fixture'
import {
  armAccounting,
  executeTrial,
  outcomeOf,
  runExecutorScenario,
  type ArmAccounting
} from './controlled-recovery-executor.fixture'
import type { FrozenPlan } from './experiment-plan'
import { buildTrialSchedule } from './trial-schedule'

export {
  CONTROLLED_BASELINE_REF,
  CONTROLLED_CANDIDATE_REF,
  CONTROLLED_CONTEXT_POLICY,
  CONTROLLED_PROJECT_KEY,
  CONTROLLED_PROVIDERS_DIGEST,
  CONTROLLED_SCORING,
  CONTROLLED_SEED
} from './controlled-recovery-fixtures.fixture'

/**
 * Controlled recovery qualification on disposable synthetic tasks (FAB-61, FAB-80,
 * FAB-81): real executor outcomes through the actual ledger and verdict path, coupled
 * to exact configuration identity in a non-active deployment cohort. Plans stay
 * `simulated`; nothing here qualifies a live deployment or changes a selection.
 */
export const CONTROLLED_DEPLOYMENT_ID = 'controlled-recovery-1'

type ArmSummary = ArmAccounting & {
  costMicros: number | null
  costQuality: string
  repairs: number | null
}

type ScenarioSummary = {
  id: string
  seed: string
  planDigest: string
  verdict: {
    outcome: string
    reasonCodes: string[]
    coverage: { units: number; plannedPairs: number; completePairs: number; omittedPairs: number }
    verdictDigest: string
  }
  primaryEffect: {
    metricId: string
    relation: string
    estimate: number | null
    low: number | null
    high: number | null
  } | null
  arms: { baseline: ArmSummary; candidate: ArmSummary }
  budget: {
    perTrialCostMicros: number
    perTrialActiveMs: number
    experimentCostMicros: number
    withinExperimentBudget: boolean
    parityAcrossArms: boolean
  }
  gaps: { unavailableTrials: number; omittedPairs: number }
  isolation: { trialsWithIsolationPassed: number; trialsTotal: number }
}

async function runScenarioSummary(id: string, frozen: FrozenPlan, parts: ScenarioParts) {
  const { ledger, outcomes } = await runExecutorScenario(frozen, parts)
  const schedule = buildTrialSchedule(frozen)
  const unavailableTrial = schedule.find(
    (trial) => outcomeOf(outcomes, trial.operationId).unavailable !== null
  )
  if (unavailableTrial) {
    const reason = outcomeOf(outcomes, unavailableTrial.operationId).unavailable
    throw new Error(`controlled-recovery:${id}:executor-unavailable:${reason}`)
  }
  const evidence = trialEvidence(frozen, ledger)
  const verdict = decideExperiment({
    frozen,
    ledger,
    evaluator: EVALUATOR,
    decidedAt: Date.now()
  })[0]
  const paired = pairedEffects(frozen, ledger, evidence, 'candidate')
  const primary = frozen.plan.metrics.find(({ role }) => role === 'primary')?.definition.id ?? null
  const effect = paired.metrics.find(({ metricId }) => metricId === primary)
  const { limits } = frozen.plan
  const parity = budgetParityOf(
    paired.totals.baseline,
    paired.totals.candidate,
    limits.experiment.costMicros
  )
  const armSummaryOf = (armId: 'baseline' | 'candidate'): ArmSummary => {
    const total = armId === 'baseline' ? paired.totals.baseline : paired.totals.candidate
    return {
      ...armAccounting(schedule, outcomes, armId),
      costMicros: total.costMicros,
      costQuality: total.costQuality,
      repairs: total.repairs
    }
  }
  const isolationPassed = schedule.filter(
    (trial) => outcomeOf(outcomes, trial.operationId).isolatedPassed
  ).length
  const summary: ScenarioSummary = {
    id,
    seed: frozen.plan.seed,
    planDigest: frozen.digest,
    verdict: {
      outcome: verdict.outcome,
      reasonCodes: [...new Set(verdict.reasons.map(({ code }) => code))],
      coverage: verdict.coverage,
      verdictDigest: evaluationVerdictDigest(verdict)
    },
    primaryEffect: effect
      ? {
          metricId: effect.metricId,
          relation: effect.effect.relation,
          estimate: effect.delta.estimate,
          low: effect.delta.low,
          high: effect.delta.high
        }
      : null,
    arms: { baseline: armSummaryOf('baseline'), candidate: armSummaryOf('candidate') },
    budget: {
      perTrialCostMicros: limits.perTrial.costMicros,
      perTrialActiveMs: limits.perTrial.activeMs,
      experimentCostMicros: limits.experiment.costMicros,
      withinExperimentBudget: parity.withinExperimentBudget,
      parityAcrossArms: parity.parityAcrossArms
    },
    gaps: { unavailableTrials: 0, omittedPairs: verdict.coverage.omittedPairs },
    isolation: { trialsWithIsolationPassed: isolationPassed, trialsTotal: schedule.length }
  }
  if (!parity.parityAcrossArms && summary.verdict.outcome === 'eligible') {
    throw new Error(`controlled-recovery:${id}:unknown-cost-eligible`)
  }
  return { summary, verdict }
}

function expectOutcome(summary: ScenarioSummary, outcome: string, code?: string): void {
  if (
    summary.verdict.outcome !== outcome ||
    (code !== undefined && !summary.verdict.reasonCodes.includes(code))
  ) {
    const { coverage } = summary.verdict
    throw new Error(
      `controlled-recovery:${summary.id}:expected-${outcome}${code === undefined ? '' : `:${code}`}` +
        `:actual-${summary.verdict.outcome}:${summary.verdict.reasonCodes.join(',')}` +
        `:coverage-units-${coverage.units}/${coverage.plannedPairs}:complete-${coverage.completePairs}:omitted-${coverage.omittedPairs}` +
        `:primary-${summary.primaryEffect?.metricId ?? 'none'}:${summary.primaryEffect?.relation ?? 'none'}:${summary.primaryEffect?.estimate ?? 'null'}`
    )
  }
}
/** The non-active cohort plan: freezing changes no selection, and rollback returns to the prior. */
export function controlledDeploymentPlanFile(): DeploymentPlanFile {
  return {
    format: 'quirky.deployment-plan',
    version: 1,
    deploymentId: CONTROLLED_DEPLOYMENT_ID,
    name: 'Controlled recovery cohort (non-active)',
    author: { kind: 'user', id: 'controlled-author' },
    candidate: CONTROLLED_CANDIDATE_REF,
    prior: CONTROLLED_BASELINE_REF,
    scoring: CONTROLLED_SCORING,
    shortlistDigest: null,
    reviewer: {
      actor: { kind: 'user', id: 'controlled-reviewer' },
      decisionId: 'controlled-review-1',
      decidedAt: 100,
      expiresAt: 100_000
    },
    budget: { currency: 'USD', costMicros: 600_000, activeMs: 3_600_000 },
    minimumUnits: 10,
    observationWindowMs: 86_400_000,
    liveTrialPercent: 10,
    criticalConstraints: ['permissions']
  }
}

export type ControlledRecoveryReport = {
  version: 1
  provenance: {
    nature: 'simulated'
    synthetic: true
    scope: 'controlled-disposable-command-tasks'
    executor: 'runHiddenTests'
    modelSessions: 0
    paidSpendMicros: 0
    productionEvidence: false
  }
  versions: { node: string; v8: string; planVersion: 1 }
  seed: string
  configurations: {
    baseline: { configurationDigest: string; definitionDigest: string }
    candidate: { configurationDigest: string; definitionDigest: string }
    cheaperCandidate: { configurationDigest: string; definitionDigest: string }
  }
  deployment: {
    deploymentId: string
    planDigest: string
    candidateDigest: string
    priorDigest: string
    scoringDigest: string
    providersDigest: string
    active: false
  }
  scenarios: ScenarioSummary[]
  thirdRun: {
    firstOutcome: string
    secondOutcome: string
    thirdOutcome: string
    thirdReasonCodes: string[]
    baselineCorrectPassed: number
    candidateCorrectPassed: number
    baselineLogicalSteps: number
    candidateLogicalSteps: number
  }
  canaryIsolation: {
    trialsTotal: number
    trialsWithIsolationPassed: number
    leakControlRefused: boolean
  }
  digest: string
}

export type ControlledQualification = {
  report: ControlledRecoveryReport
  recoveryVerdict: EvaluationVerdict
  deploymentPlanFile: DeploymentPlanFile
}

export async function controlledRecoveryQualification() {
  const recoveryParts: ScenarioParts = {
    kind: 'defect',
    baseAdd: BUGGY_ADD,
    policies: { baseline: OBSERVE_POLICY, candidate: RECOVERY_CANDIDATE_POLICY }
  }
  const recoveryFields = {
    baseline: armOf('baseline', CONTROLLED_BASELINE_REF),
    candidates: [armOf('candidate', CONTROLLED_CANDIDATE_REF)],
    cases: casesFor(20, 'defect'),
    metrics: qualityMetrics,
    minimumUnits: 20
  }
  const recoveryPlan = freezePlan({ ...recoveryFields, experimentId: 'controlled-recovery-1' })
  const recovery = await runScenarioSummary('controlled-recovery', recoveryPlan, recoveryParts)
  expectOutcome(recovery.summary, 'eligible')
  if (
    recovery.summary.primaryEffect === null ||
    recovery.summary.primaryEffect.low === null ||
    !(recovery.summary.primaryEffect.low > 0)
  ) {
    throw new Error('controlled-recovery:controlled-recovery:no-positive-low')
  }

  const recoveryAgainPlan = freezePlan({
    ...recoveryFields,
    experimentId: 'controlled-recovery-1'
  })
  if (recoveryAgainPlan.digest !== recoveryPlan.digest) {
    throw new Error('controlled-recovery:controlled-recovery:plan-digest-drift')
  }
  const recoveryAgain = await runScenarioSummary(
    'controlled-recovery',
    recoveryAgainPlan,
    recoveryParts
  )
  expectOutcome(recoveryAgain.summary, 'eligible')

  const thirdBaselineRef = refOf(
    'controlled-prior-third',
    'baseline',
    FIXED_ADD,
    OBSERVE_POLICY,
    null,
    ROOT_PARENT
  )
  const thirdPolicy: RepairPolicy = { kind: 'repair-always', repairs: [[SHORTCUT_ADD]] }
  const thirdCandidateRef = refOf(
    'controlled-candidate-third',
    'candidate',
    FIXED_ADD,
    thirdPolicy,
    CONTROLLED_CONTEXT_POLICY,
    configurationDigest(thirdBaselineRef.configuration)
  )
  const thirdPlan = freezePlan({
    ...recoveryFields,
    experimentId: 'controlled-recovery-third-1',
    baseline: armOf('baseline', thirdBaselineRef),
    candidates: [armOf('candidate', thirdCandidateRef)],
    cases: casesFor(64, 'clean-control'),
    minimumUnits: 64
  })
  const thirdParts: ScenarioParts = {
    kind: 'clean-control',
    baseAdd: FIXED_ADD,
    policies: { baseline: OBSERVE_POLICY, candidate: thirdPolicy }
  }
  const third = await runScenarioSummary('third-run-regression', thirdPlan, thirdParts)
  expectOutcome(third.summary, 'rejected', 'metric_worse')

  const cleanBaselineRef = refOf(
    'controlled-prior-clean',
    'baseline',
    FIXED_ADD,
    OBSERVE_POLICY,
    null,
    ROOT_PARENT
  )
  const noEffectCandidateRef = refOf(
    'controlled-candidate-clean',
    'candidate',
    FIXED_ADD,
    RECOVERY_CANDIDATE_POLICY,
    null,
    configurationDigest(cleanBaselineRef.configuration)
  )
  const noEffectPlan = freezePlan({
    experimentId: 'controlled-no-effect-1',
    baseline: armOf('baseline', cleanBaselineRef),
    candidates: [armOf('candidate', noEffectCandidateRef)],
    cases: casesFor(100, 'clean-control'),
    metrics: qualityMetrics,
    minimumUnits: 100
  })
  const noEffectParts: ScenarioParts = {
    kind: 'clean-control',
    baseAdd: FIXED_ADD,
    policies: { baseline: OBSERVE_POLICY, candidate: RECOVERY_CANDIDATE_POLICY }
  }
  const noEffect = await runScenarioSummary('no-effect', noEffectPlan, noEffectParts)
  expectOutcome(noEffect.summary, 'rejected', 'no_improvement')
  const fullPolicy: RepairPolicy = {
    kind: 'repair-on-failure',
    repairs: [[SHORTCUT_ADD], [FIXED_ADD]]
  }
  const shortcutPolicy: RepairPolicy = {
    kind: 'repair-on-failure',
    repairs: [[SHORTCUT_ADD]]
  }
  const cheaperBaselineRef = refOf(
    'controlled-prior-full',
    'baseline',
    SHORTCUT_ADD,
    fullPolicy,
    null,
    ROOT_PARENT
  )
  const cheaperCandidateRef = refOf(
    'controlled-candidate-shortcut',
    'candidate',
    SHORTCUT_ADD,
    shortcutPolicy,
    CONTROLLED_CONTEXT_POLICY,
    configurationDigest(cheaperBaselineRef.configuration)
  )
  const cheaperPlan = freezePlan({
    experimentId: 'controlled-cheaper-1',
    baseline: armOf('baseline', cheaperBaselineRef),
    candidates: [armOf('candidate', cheaperCandidateRef)],
    cases: casesFor(64, 'partial-defect'),
    metrics: cheaperMetrics,
    minimumUnits: 64
  })
  const cheaperParts: ScenarioParts = {
    kind: 'partial-defect',
    baseAdd: SHORTCUT_ADD,
    policies: { baseline: fullPolicy, candidate: shortcutPolicy }
  }
  const cheaper = await runScenarioSummary('cheaper-but-unsafe', cheaperPlan, cheaperParts)
  expectOutcome(cheaper.summary, 'rejected', 'metric_worse')
  const stepGain =
    cheaper.summary.arms.baseline.logicalSteps - cheaper.summary.arms.candidate.logicalSteps
  if (Math.sign(stepGain) !== 1) {
    throw new Error('controlled-recovery:cheaper-but-unsafe:not-cheaper')
  }

  const underpoweredPlan = freezePlan({
    ...recoveryFields,
    experimentId: 'controlled-recovery-underpowered-1',
    cases: casesFor(6, 'defect')
  })
  const underpowered = await runScenarioSummary(
    'underpowered-inconclusive',
    underpoweredPlan,
    recoveryParts
  )
  expectOutcome(underpowered.summary, 'inconclusive', 'too_few_units')

  const leak = await executeTrial({
    participant: participantOf(BUGGY_ADD),
    answers: answersOf(0),
    submission: { kind: 'files', files: [FIXED_ADD, canaryOf('baseline'), canaryOf('candidate')] }
  })
  const leakRefused =
    leak.unavailable === null && !leak.isolatedPassed && leak.failedCorrectChecks.length === 0
  if (!leakRefused) {
    throw new Error('controlled-recovery:canary-leak-not-refused')
  }

  const scenarios = [recovery.summary, noEffect.summary, cheaper.summary, underpowered.summary]
  const trialsTotal = scenarios.reduce((sum, entry) => sum + entry.isolation.trialsTotal, 0)
  const trialsWithIsolationPassed = scenarios.reduce(
    (sum, entry) => sum + entry.isolation.trialsWithIsolationPassed,
    0
  )
  if (trialsWithIsolationPassed !== trialsTotal) {
    throw new Error('controlled-recovery:canary-isolation')
  }
  const deploymentFrozenResult = freezeDeploymentPlan(controlledDeploymentPlanFile())
  if (!deploymentFrozenResult.ok) {
    throw new Error('controlled-recovery:deployment-plan-refused')
  }
  const deploymentFrozen = deploymentFrozenResult.frozen
  const payload = {
    version: 1 as const,
    provenance: {
      nature: 'simulated' as const,
      synthetic: true as const,
      scope: 'controlled-disposable-command-tasks' as const,
      executor: 'runHiddenTests' as const,
      modelSessions: 0 as const,
      paidSpendMicros: 0 as const,
      productionEvidence: false as const
    },
    versions: { node: process.version, v8: process.versions.v8 ?? '', planVersion: 1 as const },
    seed: CONTROLLED_SEED,
    configurations: {
      baseline: {
        configurationDigest: configurationDigest(CONTROLLED_BASELINE_REF.configuration),
        definitionDigest: CONTROLLED_BASELINE_REF.configuration.definition.digest
      },
      candidate: {
        configurationDigest: configurationDigest(CONTROLLED_CANDIDATE_REF.configuration),
        definitionDigest: CONTROLLED_CANDIDATE_REF.configuration.definition.digest
      },
      cheaperCandidate: {
        configurationDigest: configurationDigest(cheaperCandidateRef.configuration),
        definitionDigest: cheaperCandidateRef.configuration.definition.digest
      }
    },
    deployment: {
      deploymentId: deploymentFrozen.plan.deploymentId,
      planDigest: deploymentFrozen.digest,
      candidateDigest: deploymentFrozen.plan.candidateDigest,
      priorDigest: deploymentFrozen.plan.priorDigest,
      scoringDigest: CONTROLLED_SCORING.digest,
      providersDigest: CONTROLLED_PROVIDERS_DIGEST,
      active: false as const
    },
    scenarios,
    thirdRun: {
      firstOutcome: recovery.summary.verdict.outcome,
      secondOutcome: recoveryAgain.summary.verdict.outcome,
      thirdOutcome: third.summary.verdict.outcome,
      thirdReasonCodes: third.summary.verdict.reasonCodes,
      baselineCorrectPassed: third.summary.arms.baseline.correctPassed,
      candidateCorrectPassed: third.summary.arms.candidate.correctPassed,
      baselineLogicalSteps: third.summary.arms.baseline.logicalSteps,
      candidateLogicalSteps: third.summary.arms.candidate.logicalSteps
    },
    canaryIsolation: { trialsTotal, trialsWithIsolationPassed, leakControlRefused: true as const }
  }
  const qualification: ControlledQualification = {
    report: { ...payload, digest: canonicalDigest('controlled-recovery-report', payload) },
    recoveryVerdict: recovery.verdict,
    deploymentPlanFile: controlledDeploymentPlanFile()
  }
  return qualification
}
