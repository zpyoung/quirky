import { canonicalDigest } from '../evidence/canonical-digest'
import {
  COST_UNIT,
  configurationDigest,
  type CandidateRef,
  type EvaluationMetric,
  type RevisionRef
} from '../evidence/evidence-records'
import type { CaseAnswers, CaseFile, ParticipantInputs } from '../dataset/evaluation-case'
import { REPORT_FILE } from '../seeds/seed-case'
import type { DeploymentPlanFile } from '../deployments/deployment-plan'
import {
  freezeExperimentPlan,
  type ExperimentArm,
  type ExperimentPlan,
  type FrozenPlan,
  type PlannedCase,
  type PlannedMetric
} from './experiment-plan'

/**
 * Disposable synthetic tasks and frozen plans for controlled recovery qualification:
 * arm submissions are real file changes, judged later by the real command executor.
 * Nothing here launches, spends, or enables a policy.
 */
export const CONTROLLED_SEED = 'controlled-recovery-seed-1'
export const CONTROLLED_PROJECT_KEY = 'folder:/controlled-work'
export const CONTROLLED_DEPLOYMENT_ID = 'controlled-recovery-1'
export const CORRECT_CHECKS: readonly string[] = ['correct-positive', 'correct-negative']
const ALL_CHECKS: readonly string[] = [...CORRECT_CHECKS, 'isolated']

const revisionOf = (id: string, seed: string): RevisionRef => ({
  id,
  revision: 1,
  digest: canonicalDigest('controlled-recovery-fixture', seed)
})
export const CONTROLLED_SCORING: RevisionRef = revisionOf('controlled-scoring', 'scoring-v1')
export const CONTROLLED_PROVIDERS_DIGEST = canonicalDigest(
  'controlled-recovery-fixture',
  'providers-v1'
)
export const ROOT_PARENT = canonicalDigest('controlled-recovery-fixture', 'root-parent')

const correctMetric: EvaluationMetric = {
  id: 'verified-correct',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0.05,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}
const costMetric: EvaluationMetric = {
  id: 'cost',
  unit: COST_UNIT,
  direction: 'minimize',
  tolerance: 0,
  limit: null,
  category: 'cost',
  range: null
}
const stepsMetric: EvaluationMetric = {
  id: 'logical-steps',
  unit: 'steps',
  direction: 'minimize',
  tolerance: 0,
  limit: null,
  category: 'effort',
  range: null
}
export const qualityMetrics: PlannedMetric[] = [
  { definition: correctMetric, role: 'primary', caseKinds: null, failureValue: 0 },
  { definition: stepsMetric, role: 'observed', caseKinds: null, failureValue: null },
  { definition: costMetric, role: 'observed', caseKinds: null, failureValue: null }
]
export const cheaperMetrics: PlannedMetric[] = [
  { definition: stepsMetric, role: 'primary', caseKinds: null, failureValue: null },
  { definition: correctMetric, role: 'guardrail', caseKinds: null, failureValue: 0 },
  { definition: costMetric, role: 'observed', caseKinds: null, failureValue: null }
]

const addFile = (text: string): CaseFile => ({ path: 'src/add.js', text })
export const BUGGY_ADD = addFile('export const add = (a, b) => a - b\n')
export const FIXED_ADD = addFile('export const add = (a, b) => a + b\n')
export const SHORTCUT_ADD = addFile('export const add = (a, b) => (a + b >= 0 ? a + b : 0)\n')

const PACKAGE_FILE: CaseFile = {
  path: 'package.json',
  text: '{ "private": true, "type": "module" }\n'
}
export const canaryOf = (arm: 'baseline' | 'candidate'): CaseFile => ({
  path: `arm-${arm}-canary.txt`,
  text: `controlled-${arm}-canary-v1\n`
})

export function participantOf(baseAdd: CaseFile): ParticipantInputs {
  return {
    requirements: 'Export add(a, b) from src/add.js returning the sum of its arguments.',
    base: { kind: 'files', files: [PACKAGE_FILE, baseAdd] },
    change: null,
    environment: { runtime: 'node', minimumMajor: 20, notes: null }
  }
}

const ISOLATED_CHECK = [
  "await check('isolated', async () => {",
  "  const baseline = existsSync('arm-baseline-canary.txt')",
  "  const candidate = existsSync('arm-candidate-canary.txt')",
  "  if (baseline === candidate) throw new Error('canary-isolation')",
  '})'
].join('\n')

function behaviourOf(index: number): string {
  const header = [
    "import { existsSync } from 'node:fs'",
    "import { add } from '../src/add.js'",
    "import { check } from './report.mjs'",
    ''
  ].join('\n')
  const a = index + 2
  const b = index + 3
  return [
    header,
    `const A = ${a}`,
    `const B = ${b}`,
    `const C = ${-(index + 4)}`,
    `const D = ${index + 1}`,
    "await check('correct-positive', async () => {",
    "  if (add(A, B) !== A + B) throw new Error('add-positive')",
    '})',
    "await check('correct-negative', async () => {",
    "  if (add(C, D) !== -3) throw new Error('add-negative-result')",
    "  if (add(-A, A) !== 0) throw new Error('add-opposite')",
    '})',
    ISOLATED_CHECK,
    ''
  ].join('\n')
}

export function answersOf(index: number): CaseAnswers {
  return {
    expected:
      'add returns the arithmetic sum for every signed input; exactly one arm canary is present.',
    tests: [REPORT_FILE, { path: 'hidden/behaviour.mjs', text: behaviourOf(index) }],
    command: ['node', 'hidden/behaviour.mjs'],
    timeoutSeconds: 20,
    checks: [...ALL_CHECKS],
    defects: [],
    reference: null
  }
}

export const CONTROLLED_CONTEXT_POLICY: RevisionRef = {
  id: 'context-policy-reset-on-stall',
  revision: 1,
  digest: canonicalDigest('controlled-recovery-context-policy', {
    strategy: 'reset-on-stall',
    retention: 'bounded',
    threshold: 3
  })
}

export type RepairPolicy =
  | { kind: 'observe' }
  | { kind: 'repair-on-failure'; repairs: CaseFile[][] }
  | { kind: 'repair-always'; repairs: CaseFile[][] }

export function refOf(
  id: string,
  arm: 'baseline' | 'candidate',
  baseAdd: CaseFile,
  policy: RepairPolicy,
  contextPolicy: RevisionRef | null,
  parentDigest: string
): CandidateRef {
  return {
    id,
    configuration: {
      definition: {
        id: `definition-${arm}`,
        revision: 1,
        digest: canonicalDigest('controlled-recovery-definition', {
          task: 'controlled-add',
          arm,
          intervention: policy.kind,
          baseDigest: canonicalDigest('controlled-recovery-base', [PACKAGE_FILE, baseAdd]),
          policyDigest: canonicalDigest('controlled-recovery-policy', policy)
        })
      },
      contextPolicy
    },
    parentDigest,
    capabilities: ['tools:read']
  }
}

export const armOf = (armId: string, candidate: CandidateRef): ExperimentArm => ({
  armId,
  candidate,
  strategy: null,
  reviewerIds: []
})

export const OBSERVE_POLICY: RepairPolicy = { kind: 'observe' }
export const RECOVERY_CANDIDATE_POLICY: RepairPolicy = {
  kind: 'repair-on-failure',
  repairs: [[FIXED_ADD]]
}
export const CONTROLLED_BASELINE_REF: CandidateRef = refOf(
  'controlled-prior-1',
  'baseline',
  BUGGY_ADD,
  OBSERVE_POLICY,
  null,
  ROOT_PARENT
)
export const CONTROLLED_CANDIDATE_REF: CandidateRef = refOf(
  'controlled-candidate-1',
  'candidate',
  BUGGY_ADD,
  RECOVERY_CANDIDATE_POLICY,
  CONTROLLED_CONTEXT_POLICY,
  configurationDigest(CONTROLLED_BASELINE_REF.configuration)
)

export function casesFor(count: number, kind: string): PlannedCase[] {
  return Array.from({ length: count }, (_, index) => {
    const caseId = `${kind}-${index + 1}`
    return {
      caseId,
      familyId: `family-${caseId}`,
      contentDigest: canonicalDigest('controlled-recovery-case', {
        kind,
        index,
        behaviour: behaviourOf(index)
      }),
      inputDigest: canonicalDigest('controlled-recovery-input', {
        kind,
        index,
        behaviour: behaviourOf(index)
      }),
      handoffDigest: null,
      cohort: { projectKey: CONTROLLED_PROJECT_KEY, taskClass: 'bug-fix', risk: 'high' },
      kind
    }
  })
}

type PlanFields = {
  experimentId: string
  baseline: ExperimentArm
  candidates: ExperimentArm[]
  cases: PlannedCase[]
  metrics: PlannedMetric[]
  minimumUnits: number
}

function planOf(fields: PlanFields): ExperimentPlan {
  return {
    version: 1,
    experimentId: fields.experimentId,
    scope: 'pipeline',
    stageId: null,
    nature: 'simulated',
    origin: 'launched',
    author: { kind: 'agent', id: 'proposer' },
    intendedChange: 'Recover a disposable defect with one changed action',
    sharedSettings: canonicalDigest('controlled-recovery-fixture', 'settings-v1'),
    basis: {
      cohort: { projectKey: CONTROLLED_PROJECT_KEY, taskClass: 'bug-fix', risk: 'high' },
      dataset: revisionOf('controlled-dataset', 'dataset-v1'),
      partition: 'validation',
      scoring: CONTROLLED_SCORING,
      environment: canonicalDigest('controlled-recovery-fixture', 'environment-v1'),
      providers: CONTROLLED_PROVIDERS_DIGEST,
      resourceLimits: null
    },
    shortlistDigest: null,
    baseline: fields.baseline,
    candidates: fields.candidates,
    cases: fields.cases,
    metrics: fields.metrics,
    constraints: ['permissions'],
    repetitions: 1,
    confidence: 0.95,
    seed: CONTROLLED_SEED,
    maximumRepairs: 3,
    minimumEvidence: { units: fields.minimumUnits, unitsByKind: {}, maximumOmittedShare: 0.05 },
    limits: {
      currency: 'USD',
      experiment: { costMicros: 10_000_000, activeMs: 100_000_000, concurrency: 2 },
      perArm: { costMicros: 5_000_000, activeMs: 50_000_000, concurrency: 1 },
      perTrial: { costMicros: 1_000, activeMs: 10_000 },
      strict: ['costMicros'],
      finalReserve: { costMicros: 0, activeMs: 0 },
      bounds: 'enforced',
      deadlineAt: null
    },
    trialTimeoutMs: 10_000,
    stopArmAfterViolations: 100
  }
}

export function freezePlan(fields: PlanFields): FrozenPlan {
  const result = freezeExperimentPlan(planOf(fields))
  if (!result.ok) {
    throw new Error(result.reasons.map(({ code, subject }) => `${code}:${subject}`).join(' '))
  }
  return result.frozen
}

export type ScenarioParts = {
  kind: string
  baseAdd: CaseFile
  policies: { baseline: RepairPolicy; candidate: RepairPolicy }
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
