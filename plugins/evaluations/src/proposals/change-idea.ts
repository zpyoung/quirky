import { z } from 'zod'
import { caseFactsSchema } from '../dataset/evaluation-case'
import { experimentDataset } from '../dataset/experiment-basis'
import type { Freeze } from '../dataset/family-partitions'
import type { AllowedChange } from '../evidence/artifact-changes'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import type { Actor, CandidateRef, TaskCohort } from '../evidence/evidence-records'
import { HIDDEN_TESTS } from '../experiments/hidden-test-scorer'
import { CLEAN_CONTROLS_PASS } from '../experiments/recorded-plan'
import { DAY_MS } from '../overview/run-overview'
import { searchObjective, type SearchFile } from '../search/search-file'
import {
  draftInputSchema,
  hypothesisSchema,
  proposedChangeSchema,
  type DraftInput
} from './proposal-record'
import type { PatternContrast } from './task-units'

const TARGET = 'hidden-tests-passed'
const { taskClass: taskClassSchema, risk: riskSchema } = caseFactsSchema.shape

/** What decides whether work is accepted. A proposal may never change it, whatever it asks for. */
export const PROTECTED_PATHS = [
  '/id',
  '/defaultFor',
  '/stages/*/id',
  '/stages/*/gate',
  '/stages/*/required',
  '/stages/*/interactive',
  '/stages/*/skipConditions',
  '/stages/*/handoffApproval',
  '/stages/*/handoff',
  '/stages/*/rounds/*/handoff',
  '/stages/*/limits'
] as const

const inEachStage = (kind: AllowedChange['kind'], paths: readonly string[]): AllowedChange[] =>
  paths.map((path) => ({ kind, path: `/stages/*/${path}` }))

const CHANGEABLE = {
  prompt: inEachStage('prompt', ['prompt', 'rounds/fix/prompt', 'rounds/agent/prompt']),
  skill: inEachStage('skill', ['skill', 'rounds/fix/skill', 'rounds/agent/skill']),
  reviewer: inEachStage('reviewer', [
    'rounds/check/prompt',
    'rounds/check/skill',
    'rounds/check/cast'
  ]),
  model: inEachStage('model-binding', ['cast', 'rounds/fix/cast', 'rounds/agent/cast'])
} as const

const [, , productCode] = proposedChangeSchema.options
/** Nothing stores the text of a changed pipeline yet, so an exact change can only be refused. */
const directChange = z.looseObject({ kind: z.literal('direct') })

/** Everything else, such as the parent, the cases and what is protected, comes from the host. */
const searchIdea = z.strictObject({
  kind: z.literal('objective'),
  parts: z
    .array(z.enum(['prompt', 'skill', 'reviewer', 'model']))
    .min(1)
    .max(4),
  /** Such as the version of the system and the tools. An experiment has to name the same. */
  environment: z.string().trim().min(1).max(500),
  /** Such as the provider, model and version. Every attempt uses the same. */
  providers: z.string().trim().min(1).max(500),
  /** One attempt that costs more counts as failed. */
  attemptCostMicros: z.number().int().positive(),
  /** Most changes to try. */
  drafts: z.number().int().min(1).max(30).default(10),
  /** The last day of the search. A date stays the same when the request is repeated. */
  until: z.iso.date()
})

const { shape } = draftInputSchema

export const changeIdeaSchema = z.strictObject({
  title: shape.title,
  statement: hypothesisSchema.shape.statement,
  /** Smallest rise in the share of solved cases that is worth having. */
  minimumEffect: z.number().positive().max(1),
  falsifiers: hypothesisSchema.shape.falsifiers,
  negativeCases: shape.negativeCases,
  successCriteria: shape.successCriteria,
  rejectionConditions: shape.rejectionConditions,
  rollbackTriggers: shape.rollbackTriggers,
  minimumUnits: shape.minimumUnits,
  spendLimitMicros: shape.spendLimitMicros,
  change: z.discriminatedUnion('kind', [searchIdea, productCode, directChange])
})

export type ChangeIdea = z.infer<typeof changeIdeaSchema>
type SearchIdea = z.infer<typeof searchIdea>
type WrittenIdea = Omit<ChangeIdea, 'change'> & {
  change: SearchIdea | z.infer<typeof productCode>
}

export type IdeaContext = {
  operationId: string
  proposer: Actor
  cohort: TaskCohort
  parent: { current: CandidateRef; artifact: JsonValue }
  freeze: Freeze | null
}

export type SearchDraft = {
  file: SearchFile
  change: Extract<DraftInput['change'], { kind: 'objective' }>
}

/** Null when no cases are frozen that a search may learn from. */
function searchFor(
  idea: WrittenIdea & { change: SearchIdea },
  proposalId: string,
  { proposer, cohort, parent, freeze }: IdeaContext
): SearchDraft | null {
  const digests = (freeze?.members ?? []).flatMap(({ partition, digest }) =>
    partition === 'development' ? [digest] : []
  )
  const taskClass = taskClassSchema.safeParse(cohort.taskClass)
  const risk = riskSchema.safeParse(cohort.risk)
  if (freeze === null || digests.length === 0 || !taskClass.success || !risk.success) {
    return null
  }
  const { change, title, statement, minimumUnits, spendLimitMicros } = idea
  const { definition } = parent.current.configuration
  const pipeline = `${definition.id} ${definition.revision}`.slice(0, 100)
  const file: SearchFile = {
    format: 'quirky.search',
    version: 1,
    name: title.slice(0, 200),
    question: statement.slice(0, 2000),
    author: proposer,
    taskClass: taskClass.data,
    risk: risk.data,
    baseline: { name: pipeline, artifact: z.json().parse(parent.artifact), definition },
    allowedChanges: [...new Set(change.parts)].flatMap((part) => CHANGEABLE[part]),
    protectedPaths: [...PROTECTED_PATHS],
    target: { metric: TARGET, value: null },
    metrics: [{ id: TARGET, tolerance: 0.05, limit: null }],
    constraints: [CLEAN_CONTROLS_PASS],
    repetitions: 1,
    confidence: 0.95,
    minimumUnits,
    limits: {
      // The comparison is paid from the other half.
      costMicros: Math.max(1, Math.floor(spendLimitMicros / 2)),
      attemptCostMicros: change.attemptCostMicros,
      drafts: change.drafts,
      // The day that the person chose ends it, and that is part of the objective.
      days: 365
    },
    trialTimeoutMs: DAY_MS,
    stopAfterDraftsWithoutProgress: 3,
    shortlistLimit: 3,
    sharedSettings: pipeline,
    environment: change.environment,
    providers: change.providers,
    seed: proposalId
  }
  const objective = searchObjective(file, {
    id: `objective_${proposalId}`,
    proposalId,
    projectKey: cohort.projectKey,
    dataset: experimentDataset('search', freeze, digests),
    deadlineAt: Date.parse(change.until) + DAY_MS - 1
  })
  return { file, change: { kind: 'objective', objective } }
}

/** The same request gives the same draft, so a repeat after a lost answer finds the first one. */
export function toDraft(
  idea: WrittenIdea,
  context: IdeaContext
): { draft: DraftInput; search: SearchFile | null } | null {
  const { operationId, proposer, cohort, parent } = context
  const { change: wanted, statement, minimumEffect, falsifiers, ...rest } = idea
  const id = `improvement_${canonicalDigest('improvement', [proposer, operationId]).slice(0, 40)}`
  const planned =
    wanted.kind === 'objective'
      ? searchFor({ ...idea, change: wanted }, id, context)
      : { change: wanted, file: null }
  if (planned === null) {
    return null
  }
  const { change, file: search } = planned
  return {
    search,
    draft: {
      ...rest,
      version: 1,
      id,
      hypothesis: { statement, metricId: TARGET, direction: 'maximize', minimumEffect, falsifiers },
      cohort,
      parent: parent.current,
      change,
      protectedOutcomes: [CLEAN_CONTROLS_PASS],
      reviewer: HIDDEN_TESTS,
      evidenceIds: []
    }
  }
}

type Template = Pick<ChangeIdea, 'title' | 'statement'> & {
  parts: SearchIdea['parts']
}

/** The panel shows these in the language of the person who reads them. */
const TEMPLATES: Record<string, Template> = {
  'repeated-failure': {
    title: 'Fix the cause before the same check runs again',
    statement: 'Clearer instructions for repairs solve more cases when a check fails twice.',
    parts: ['prompt', 'skill']
  },
  'trace-repeated-check-failure': {
    title: 'Fix the cause before the same check runs again',
    statement: 'Clearer instructions for repairs solve more cases when a check fails twice.',
    parts: ['prompt', 'skill']
  },
  'trace-alternating-check-failures': {
    title: 'Stop switching approaches when checks alternate',
    statement: 'Clearer instructions solve more cases without alternating between failing checks.',
    parts: ['prompt', 'skill']
  },
  'trace-repeated-tool-failure': {
    title: 'Fix the cause before the same tool fails again',
    statement:
      'Clearer instructions for repairs solve more cases when a tool fails twice in one run.',
    parts: ['prompt', 'skill']
  },
  'trace-eviction-recovery': {
    title: 'Keep context that had to be read back',
    statement:
      'Better retention solves more cases when the same unchanged output is recovered twice.',
    parts: ['prompt', 'skill']
  },
  'restarted-work': {
    title: 'Finish the work in one run',
    statement: 'Clearer instructions solve more cases without starting the work again.',
    parts: ['prompt', 'skill']
  },
  'no-independent-review': {
    title: 'Review the work before it is delivered',
    statement: 'A better reviewer finds problems that otherwise reach the delivery.',
    parts: ['reviewer']
  },
  'person-stepped-in': {
    title: 'Need fewer decisions during the work',
    statement: 'Clearer instructions solve more cases with fewer decisions along the way.',
    parts: ['prompt', 'skill']
  },
  'poor-context': {
    title: 'Check what each look is given',
    statement: 'Clearer instructions solve more cases when detectors see the work they judge.',
    parts: ['prompt', 'skill']
  },
  'wrong-parallelism': {
    title: 'Check how the looking is split',
    statement: 'A better reviewer split solves more cases when parallel looks judge the same work.',
    parts: ['reviewer']
  },
  'escaped-defects': {
    title: 'Find defects before delivery, not after',
    statement: 'A better reviewer solves more cases when defects no longer escape delivery.',
    parts: ['reviewer']
  },
  'overridden-gates': {
    title: 'Fix what gates object to instead of overriding them',
    statement: 'Clearer instructions solve more cases when gates are not overridden.',
    parts: ['reviewer']
  },
  'redundant-stages': {
    title: 'Check stages that ran nothing',
    statement: 'Clearer instructions solve more cases when stages with no session are checked.',
    parts: ['prompt']
  },
  'human-rework': {
    title: 'Check where people are redoing failed work',
    statement: 'Clearer instructions solve more cases with less time people spend on failed tasks.',
    parts: ['prompt', 'skill']
  },
  'wasted-review-rounds': {
    title: 'Do not spend another review round on unchanged work',
    statement:
      'Clearer instructions solve more cases without re-reviewing the same work unchanged.',
    parts: ['reviewer']
  },
  'pr-failure-risk': {
    title: 'Pass the last checks before delivery',
    statement:
      'A better reviewer solves more cases when work is not delivered while its checks still fail.',
    parts: ['reviewer']
  }
}

/** Two answers to one trace signal. The taken side is the one the finding accuses. */
const RESPONSE_TEMPLATES: Record<string, Template> = {
  'retry>context-reset': {
    title: 'Reset the context instead of retrying',
    statement:
      'Resetting the context after the same check fails twice solves more cases than retrying with the same context.',
    parts: ['prompt', 'skill']
  },
  'retry>research': {
    title: 'Gather context before retrying',
    statement: 'Reading more of the work after a failure solves more cases than retrying at once.',
    parts: ['prompt', 'skill']
  }
}

/** The author of what the templates say. Another ID than the tests', which judge the result. */
export const TEMPLATE_AUTHOR: Actor = { kind: 'plugin', id: 'quirky.evaluations.patterns' }

/** A first draft from fixed words. The person who asks for it sets only its terms. */
export function ideaFor(
  patternId: string,
  terms: Pick<ChangeIdea, 'spendLimitMicros'> &
    Pick<SearchIdea, 'environment' | 'providers' | 'attemptCostMicros' | 'until'>,
  contrast?: PatternContrast
): ChangeIdea | null {
  const byKey = (templates: Record<string, Template>, key: string) =>
    Object.hasOwn(templates, key) ? templates[key] : undefined
  const template =
    contrast?.kind === 'intervention'
      ? byKey(RESPONSE_TEMPLATES, `${contrast.taken}>${contrast.instead}`)
      : byKey(TEMPLATES, patternId)
  if (!template) {
    return null
  }
  const { parts, ...words } = template
  const { spendLimitMicros, environment, providers, attemptCostMicros, until } = terms
  return changeIdeaSchema.parse({
    ...words,
    minimumEffect: 0.1,
    falsifiers: ['The share of solved cases does not rise by 10 points.'],
    negativeCases: ['Work that was already right at the first attempt.'],
    successCriteria: ['The share of solved cases rises by at least 10 points.'],
    rejectionConditions: ['A case without a defect fails.'],
    rollbackTriggers: ['Fewer issues stay solved than before.'],
    minimumUnits: 20,
    spendLimitMicros,
    change: { kind: 'objective', parts, environment, providers, attemptCostMicros, until }
  })
}
