import { z } from 'zod'
import { caseFactsSchema } from '../dataset/evaluation-case'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  configurationDigest,
  COST_UNIT,
  decisionReason,
  MIXED_COHORT_VALUE,
  revisionRefSchema,
  tokenSchema,
  type ConfigurationRef,
  type DecisionReason,
  type EvaluationMetric,
  type RevisionRef
} from '../evidence/evidence-records'
import type { ExperimentPlan } from './experiment-plan'

export const CLEAN_CONTROLS_PASS = 'clean-controls-pass'
const CHECK_PREFIX = 'check:'

/** All that Quirky can learn about an attempt that someone else ran. */
export const MEASURABLE = {
  'hidden-tests-passed': {
    unit: 'share',
    direction: 'maximize',
    category: 'quality',
    range: { min: 0, max: 1 }
  },
  cost: { unit: COST_UNIT, direction: 'minimize', category: 'cost', range: null },
  time: { unit: 'ms', direction: 'minimize', category: 'latency', range: null }
} as const satisfies Record<string, Omit<EvaluationMetric, 'id' | 'tolerance' | 'limit'>>

export const HIDDEN_TEST_SCORING: RevisionRef = {
  id: 'hidden-tests',
  revision: 1,
  digest: canonicalDigest('scoring', ['hidden-tests', 1])
}

/** The agents have already run, so ending early for a limit would only throw results away. */
const NO_LIMIT = 1_000_000_000_000_000
const NEVER_STOP = 1_000_000

export const planText = (max: number) => z.string().trim().min(1).max(max)
const text = planText
const { taskClass, risk } = caseFactsSchema.shape
const caseKind = z.enum(['defect', 'clean-control'])

const armSchema = z.strictObject({
  id: tokenSchema,
  name: text(100),
  /** What a person uses for each attempt. Text here is part of the plan, so it can't change. */
  setup: text(1000),
  /** Set when it is a stored pipeline, so that results on it can be found again. */
  definition: revisionRefSchema.nullable().default(null),
  contextPolicy: revisionRefSchema.nullable().default(null),
  strategy: z.enum(['persistent', 'fresh', 'adaptive']).nullable().default(null)
})

export const recordedPlanSchema = z.strictObject({
  format: z.literal('quirky.recorded-experiment'),
  version: z.literal(1),
  name: text(200),
  purpose: z.enum(['search', 'shortlist']),
  scope: z.literal('pipeline'),
  intendedChange: text(2000),
  author: actorSchema,
  taskClass,
  risk,
  baseline: armSchema,
  candidates: z.array(armSchema).min(1).max(8),
  /** Model, effort, tools and everything else that all of them have in common. */
  sharedSettings: text(2000),
  metrics: z
    .array(
      z.strictObject({
        id: z.enum(['hidden-tests-passed', 'cost', 'time']),
        role: z.enum(['primary', 'guardrail', 'observed']),
        tolerance: z.number().nonnegative(),
        limit: z.number().nullable().default(null),
        caseKinds: z.array(caseKind).min(1).max(2).nullable().default(null)
      })
    )
    .min(1)
    .max(3),
  constraints: z
    .array(z.string().regex(/^(?:clean-controls-pass|check:[a-z0-9][a-z0-9-]{0,63})$/))
    .min(1)
    .max(32),
  repetitions: z.number().int().min(1).max(20),
  confidence: z.number().min(0.8).max(0.999).default(0.95),
  minimumEvidence: z.strictObject({
    units: z.number().int().positive(),
    unitsByKind: z.partialRecord(caseKind, z.number().int().positive()).default({}),
    maximumOmittedShare: z.number().min(0).max(1)
  }),
  /** An attempt that cost more or took longer counts as one that ran out. */
  limits: z.strictObject({ costMicros: z.number().int().positive() }),
  trialTimeoutMs: z.number().int().positive(),
  maximumRepairs: z.number().int().min(0).max(100).default(0),
  /** Such as the version of the system and the tools. Attempts name it again, and it has to match. */
  environment: text(500),
  /** Such as the provider, model and version. */
  providers: text(500),
  seed: text(200)
})

export type RecordedPlan = z.infer<typeof recordedPlanSchema>
export type RecordedArm = z.infer<typeof armSchema>
type ParsedPlan = { ok: true; plan: RecordedPlan } | { ok: false; reasons: DecisionReason[] }

/** One case of the dataset. `checks` is null once its text is erased. */
export type RecordedCase = {
  taskId: string
  inputDigest: string
  family: string
  label: z.infer<typeof caseKind>
  taskClass: string
  risk: string
  checks: readonly string[] | null
}

/** What these fields ask for exists, but not for attempts that a person makes. */
const askedFor = z.object({
  scope: z.unknown(),
  purpose: z.unknown(),
  taskClass: z.unknown(),
  risk: z.unknown()
})

export function malformedFields({ issues }: Pick<z.ZodError, 'issues'>): string[] {
  const fields = issues.flatMap((issue) =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => [...issue.path, key].join('.'))
      : [issue.path.join('.')]
  )
  return [...new Set(fields)]
}

export function parseRecordedPlan(value: unknown): ParsedPlan {
  const asked = askedFor.safeParse(value)
  const isMixed = asked.success && [asked.data.taskClass, asked.data.risk].includes('mixed')
  const refused = asked.success
    ? [
        ...(asked.data.scope === 'stage' || asked.data.scope === 'reviewer'
          ? [decisionReason('scope_not_recordable', asked.data.scope)]
          : []),
        ...(asked.data.purpose === 'qualification'
          ? [decisionReason('holdout_not_recordable', asked.data.purpose)]
          : []),
        ...(isMixed ? [decisionReason('cohort_mixed', MIXED_COHORT_VALUE)] : [])
      ]
    : []
  const parsed = recordedPlanSchema.safeParse(value)
  if (parsed.success && refused.length === 0) {
    return { ok: true, plan: parsed.data }
  }
  return {
    ok: false,
    reasons:
      refused.length > 0
        ? refused
        : malformedFields(parsed.error ?? { issues: [] }).map((field) =>
            decisionReason('plan_malformed', field)
          )
  }
}

/** The same words give the same digest, whether they come from the plan or from an attempt. */
export function statedCondition(kind: 'environment' | 'providers', words: string): string {
  return canonicalDigest(kind, words.trim().replace(/\s+/g, ' '))
}

/** Ways of repairing may differ in nothing else, so there the text says how the context is handled. */
export function armConfiguration({ id, setup, definition, contextPolicy, strategy }: RecordedArm) {
  const digest = canonicalDigest('setup', setup)
  return {
    definition:
      definition ??
      (strategy === null
        ? { id, revision: 1, digest }
        : { id: 'repair', revision: 1, digest: canonicalDigest('setup', 'repair') }),
    contextPolicy:
      contextPolicy ?? (strategy === null ? null : { id: strategy, revision: 1, digest })
  } satisfies ConfigurationRef
}

export const recordedArms = ({ baseline, candidates }: RecordedPlan): RecordedArm[] => [
  baseline,
  ...candidates
]

/** Another kind of work would make the group mixed, and nothing could be compared with it. */
export function casesOf(
  plan: Pick<RecordedPlan, 'taskClass' | 'risk'>,
  cases: readonly RecordedCase[]
): RecordedCase[] {
  return cases.filter((item) => item.taskClass === plan.taskClass && item.risk === plan.risk)
}

/** A condition that no case can show would only ever pass. */
export function unjudgeable(
  { constraints }: Pick<RecordedPlan, 'constraints'>,
  cases: readonly RecordedCase[]
): DecisionReason[] {
  return constraints
    .filter((constraint) =>
      constraint === CLEAN_CONTROLS_PASS
        ? cases.every(({ label }) => label !== 'clean-control')
        : cases.every(({ checks }) => !checks?.includes(constraint.slice(CHECK_PREFIX.length)))
    )
    .map((constraint) => decisionReason('constraint_not_judgeable', constraint))
}

/** Whether an attempt met one of the plan's conditions. A case without the check can't break it. */
export function conditionStatus(
  constraint: string,
  { label, checks }: Pick<RecordedCase, 'label' | 'checks'>,
  failedChecks: readonly string[]
): 'passed' | 'failed' | 'unknown' {
  if (constraint === CLEAN_CONTROLS_PASS) {
    return label === 'clean-control' && failedChecks.length > 0 ? 'failed' : 'passed'
  }
  const check = constraint.slice(CHECK_PREFIX.length)
  return failedChecks.includes(check) ? 'failed' : checks === null ? 'unknown' : 'passed'
}

/** Everything that the file leaves out is the same for every experiment with recorded attempts. */
export function experimentDraft(
  plan: RecordedPlan,
  projectKey: string,
  dataset: RevisionRef,
  cases: readonly RecordedCase[],
  /** Of the frozen shortlist that it compares, when a search made one. */
  shortlistDigest: string | null = null
): ExperimentPlan {
  const cohort = { projectKey, taskClass: plan.taskClass, risk: plan.risk }
  const parentDigest = configurationDigest(armConfiguration(plan.baseline))
  const arm = (item: RecordedArm): ExperimentPlan['baseline'] => ({
    armId: item.id,
    candidate: {
      id: item.id,
      configuration: armConfiguration(item),
      parentDigest,
      capabilities: []
    },
    strategy: item.strategy,
    reviewerIds: []
  })
  const attempts = Math.max(1, cases.length * plan.repetitions * (1 + plan.candidates.length))
  const group = { costMicros: NO_LIMIT, activeMs: NO_LIMIT, concurrency: attempts }
  return {
    version: 1,
    experimentId: 'recorded',
    scope: plan.scope,
    stageId: null,
    nature: 'measured',
    origin: 'recorded',
    author: plan.author,
    intendedChange: plan.intendedChange,
    sharedSettings: canonicalDigest('shared-settings', plan.sharedSettings),
    basis: {
      cohort,
      dataset,
      partition: plan.purpose === 'search' ? 'development' : 'validation',
      scoring: HIDDEN_TEST_SCORING,
      environment: statedCondition('environment', plan.environment),
      providers: statedCondition('providers', plan.providers),
      resourceLimits: null
    },
    shortlistDigest,
    baseline: arm(plan.baseline),
    candidates: plan.candidates.map(arm),
    cases: cases.map(({ taskId, family, inputDigest, label }) => ({
      caseId: taskId,
      familyId: canonicalDigest('family', family),
      contentDigest: inputDigest,
      inputDigest,
      handoffDigest: null,
      cohort,
      kind: label
    })),
    metrics: plan.metrics.map(({ id, role, tolerance, limit, caseKinds }) => ({
      definition: { ...MEASURABLE[id], id, tolerance, limit },
      role,
      caseKinds,
      failureValue: id === 'hidden-tests-passed' ? 0 : null
    })),
    constraints: plan.constraints,
    repetitions: plan.repetitions,
    confidence: plan.confidence,
    seed: plan.seed,
    maximumRepairs: plan.maximumRepairs,
    minimumEvidence: plan.minimumEvidence,
    limits: {
      currency: 'USD',
      experiment: group,
      perArm: group,
      perTrial: { costMicros: plan.limits.costMicros, activeMs: plan.trialTimeoutMs },
      strict: [],
      finalReserve: { costMicros: 0, activeMs: 0 },
      bounds: 'estimate',
      deadlineAt: null
    },
    trialTimeoutMs: plan.trialTimeoutMs,
    stopArmAfterViolations: NEVER_STOP
  }
}
