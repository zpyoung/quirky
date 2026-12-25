import { z } from 'zod'
import { datasetDigest, experimentDataset } from '../dataset/experiment-basis'
import type { Freeze } from '../dataset/family-partitions'
import type { AllowedChange } from '../evidence/artifact-changes'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import type { Actor, CandidateRef, TaskCohort } from '../evidence/evidence-records'
import { HIDDEN_TESTS } from '../experiments/hidden-test-scorer'
import {
  CLEAN_CONTROLS_PASS,
  HIDDEN_TEST_SCORING,
  MEASURABLE,
  statedCondition
} from '../experiments/recorded-plan'
import { DAY_MS } from '../overview/run-overview'
import {
  draftInputSchema,
  hypothesisSchema,
  proposedChangeSchema,
  type DraftInput
} from './proposal-record'

const HOUR_MS = 3_600_000
const TARGET = 'hidden-tests-passed'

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
  attempts: z.number().int().min(1).max(30).default(10),
  hours: z.number().int().min(1).max(168).default(24),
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

/** Null when no cases are frozen that a search may learn from. */
function objectiveOf(
  { spendLimitMicros, minimumUnits, change }: WrittenIdea & { change: SearchIdea },
  proposalId: string,
  { proposer, cohort, parent, freeze }: IdeaContext
): DraftInput['change'] | null {
  const development = (freeze?.members ?? []).filter(({ partition }) => partition === 'development')
  if (freeze === null || development.length === 0) {
    return null
  }
  const digests = development.map(({ digest }) => digest)
  return {
    kind: 'objective',
    objective: {
      version: 1,
      id: `objective_${proposalId}`,
      revision: 1,
      proposalId,
      author: proposer,
      baseline: parent.current,
      cohort,
      dataset: experimentDataset('search', freeze, digests),
      developmentDigest: datasetDigest('search', digests),
      scoring: HIDDEN_TEST_SCORING,
      environment: statedCondition('environment', change.environment),
      targetMetricId: TARGET,
      targetValue: null,
      metrics: [{ ...MEASURABLE[TARGET], id: TARGET, tolerance: 0.05, limit: null }],
      constraints: [CLEAN_CONTROLS_PASS],
      minimumUnits,
      allowedChanges: [...new Set(change.parts)].flatMap((part) => CHANGEABLE[part]),
      protectedPaths: [...PROTECTED_PATHS],
      protectedInputs: {
        setup: canonicalDigest('protected-setup', [parent.current.configuration, PROTECTED_PATHS]),
        scoring: HIDDEN_TEST_SCORING.digest
      },
      limits: {
        // The comparison and the final check are paid from the other half.
        costMicros: Math.max(1, Math.floor(spendLimitMicros / 2)),
        activeMs: change.hours * HOUR_MS,
        attempts: change.attempts,
        deadlineAt: Date.parse(change.until) + DAY_MS - 1
      },
      stopAfterAttemptsWithoutProgress: 3,
      shortlistLimit: 3
    }
  }
}

/** The same request gives the same draft, so a repeat after a lost answer finds the first one. */
export function toDraft(idea: WrittenIdea, context: IdeaContext): DraftInput | null {
  const { operationId, proposer, cohort, parent } = context
  const { change: wanted, statement, minimumEffect, falsifiers, ...rest } = idea
  const id = `improvement_${canonicalDigest('improvement', [proposer, operationId]).slice(0, 40)}`
  const change =
    wanted.kind === 'objective' ? objectiveOf({ ...idea, change: wanted }, id, context) : wanted
  return (
    change && {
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
  )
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
    title: 'Need a person less often',
    statement: 'Clearer instructions solve more cases without a person’s decision.',
    parts: ['prompt', 'skill']
  }
}

/** The author of what the templates say. Another ID than the tests', which judge the result. */
export const TEMPLATE_AUTHOR: Actor = { kind: 'plugin', id: 'quirky.evaluations.patterns' }

/** A first draft from fixed words. The person who asks for it sets only its terms. */
export function ideaFor(
  patternId: string,
  terms: Pick<ChangeIdea, 'spendLimitMicros'> & Pick<SearchIdea, 'environment' | 'until'>
): ChangeIdea | null {
  const template = Object.hasOwn(TEMPLATES, patternId) ? TEMPLATES[patternId] : undefined
  if (!template) {
    return null
  }
  const { parts, ...words } = template
  const { spendLimitMicros, environment, until } = terms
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
    change: { kind: 'objective', parts, environment, until }
  })
}
