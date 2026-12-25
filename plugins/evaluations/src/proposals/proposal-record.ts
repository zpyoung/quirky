import { z } from 'zod'
import { artifactChangeSchema, changeKindSchema } from '../evidence/artifact-changes'
import { measuredEffectSchema } from '../evidence/evaluation-verdict'
import {
  actorSchema,
  candidateRefSchema,
  configurationDigest,
  decisionReasonSchema,
  epochMsSchema,
  isSameActor,
  partitionSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type Actor
} from '../evidence/evidence-records'
import { searchObjectiveSchema } from '../evidence/search-objective'
import { confounderSchema } from './confounders'
import { GROUP_DIMENSIONS, patternRefSchema, runBasisSchema } from './run-observation'
import { patternContrastSchema } from './task-units'

const wholeAmount = z.number().int().positive()
const count = z.number().int().nonnegative()
const statement = z.string().trim().min(1).max(4096)
const statements = z.array(statement).min(1).max(32)

export const SOURCE_LIMIT = 64

const outcomeCountsSchema = z.strictObject({ succeeded: count, failed: count, unknown: count })

export const proposalOriginSchema = z.enum(['run-analysis', 'trace-analysis', 'manual'])

export const hypothesisSchema = z.strictObject({
  statement,
  metricId: tokenSchema,
  direction: z.enum(['maximize', 'minimize']),
  /** Smallest improvement worth having, in the metric's unit. */
  minimumEffect: z.number().positive(),
  /** Observations that would prove it wrong. */
  falsifiers: statements
})

export const proposedChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('direct'),
    changeKind: changeKindSchema,
    candidate: candidateRefSchema,
    changes: z.array(artifactChangeSchema).max(256)
  }),
  z.strictObject({ kind: z.literal('objective'), objective: searchObjectiveSchema }),
  /** A maintainer may turn it into an issue. It has no candidate and no trial. */
  z.strictObject({
    kind: z.literal('product-code'),
    issueDraft: z.strictObject({ title: statement.max(256), body: statement.max(65_536) })
  })
])

export const proposalSourceSchema = z.strictObject({
  sourceId: tokenSchema,
  origin: proposalOriginSchema,
  proposer: actorSchema,
  pattern: patternRefSchema,
  contrast: patternContrastSchema,
  snapshotDigest: sha256Schema,
  window: z.strictObject({ from: epochMsSchema, to: epochMsSchema }),
  /** What the compared tasks share, which can be narrower than the cohort. */
  group: z.partialRecord(z.enum(GROUP_DIMENSIONS), z.string()),
  inputRevision: sha256Schema,
  tasks: z.strictObject({ present: count, absent: count, unknown: count }),
  outcomes: z.strictObject({ present: outcomeCountsSchema, absent: outcomeCountsSchema }),
  coverage: z.number().min(0).max(1),
  metricId: tokenSchema,
  /** With the pattern minus without it. */
  effect: measuredEffectSchema,
  runIds: z.array(tokenSchema),
  contraryRunIds: z.array(tokenSchema),
  evidenceIds: z.array(tokenSchema),
  /** Every run behind the comparison, not only the cited ones. */
  runBases: z.array(runBasisSchema),
  /** Only `current` counts. The others stay visible and are never pooled with it. */
  state: z.enum(['current', 'incompatible-revision', 'stale'])
})

export const recordedVerdictSchema = z.strictObject({
  id: tokenSchema,
  digest: sha256Schema,
  planDigest: sha256Schema,
  candidateDigest: sha256Schema,
  partition: partitionSchema,
  outcome: z.enum(['eligible', 'rejected', 'inconclusive']),
  evidenceIds: z.array(tokenSchema),
  /** Why this result can't lead to a rollout. */
  offerBlockers: z.array(decisionReasonSchema)
})

/** A trial that ended undecided before a larger one replaced it. Its results are never pooled. */
export const earlierTrialSchema = z.strictObject({
  trialIdentity: sha256Schema,
  operationId: tokenSchema,
  planDigest: sha256Schema,
  /** Independent issue families it planned. */
  units: wholeAmount,
  /** What it and any search before it spent. A cost that nobody measured counts at its limit. */
  chargedMicros: count,
  verdicts: z.array(recordedVerdictSchema).min(1)
})

export const proposalStatusSchema = z.enum([
  'draft',
  'in-review',
  'authorized',
  'queued',
  'searching',
  'testing',
  'evaluated',
  'offered',
  'dismissed',
  'stale'
])

const proposalContent = {
  version: z.literal(1),
  id: tokenSchema,
  title: statement.max(256),
  hypothesis: hypothesisSchema,
  cohort: taskCohortSchema,
  parent: candidateRefSchema,
  change: proposedChangeSchema,
  /** Cases where the change should not help or might do harm. */
  negativeCases: statements,
  /** Metric or constraint IDs that must not get worse. */
  protectedOutcomes: z.array(tokenSchema).min(1).max(32),
  minimumUnits: wholeAmount,
  successCriteria: statements,
  rejectionConditions: statements,
  rollbackTriggers: statements,
  spendLimitMicros: wholeAmount,
  reviewer: actorSchema
}

/** What a proposer may write. The host adds who it was and the observations behind it. */
export const draftInputSchema = z.strictObject({
  ...proposalContent,
  /** Anything cited beyond the analysis itself. The host looks each one up. */
  evidenceIds: z.array(tokenSchema).max(64)
})

export const proposalSchema = z.strictObject({
  ...proposalContent,
  /** The same improvement, whoever proposes it and on whatever parent. */
  identity: sha256Schema,
  /** The improvement on this parent. A retry has its own. Null when there is nothing to try. */
  trialIdentity: sha256Schema.nullable(),
  pattern: patternRefSchema.nullable(),
  sources: z.array(proposalSourceSchema).min(1).max(SOURCE_LIMIT),
  confounders: z.array(confounderSchema),
  proposer: actorSchema,
  createdAt: epochMsSchema,
  status: proposalStatusSchema,
  authorization: z
    .strictObject({ actor: actorSchema, budgetMicros: wholeAmount, at: epochMsSchema })
    .nullable(),
  dismissal: z
    .strictObject({ reason: statement, actor: actorSchema, at: epochMsSchema })
    .nullable(),
  links: z.strictObject({
    objectiveDigest: sha256Schema.nullable(),
    operationId: tokenSchema.nullable(),
    searchId: tokenSchema.nullable(),
    shortlistDigest: sha256Schema.nullable(),
    shortlisted: z.array(sha256Schema),
    /** The comparison plan and, after a search, the holdout plan. The last one is active. */
    planDigests: z.array(sha256Schema).max(2),
    verdicts: z.array(recordedVerdictSchema)
  }),
  /** Oldest first. The current trial follows the last one. */
  earlierTrials: z.array(earlierTrialSchema),
  history: z.array(
    z.strictObject({
      eventId: tokenSchema,
      eventDigest: sha256Schema,
      type: tokenSchema,
      actor: actorSchema,
      at: epochMsSchema,
      from: proposalStatusSchema,
      to: proposalStatusSchema
    })
  )
})

export type ProposalOrigin = z.infer<typeof proposalOriginSchema>
export type ProposedChange = z.infer<typeof proposedChangeSchema>
export type ProposalSource = z.infer<typeof proposalSourceSchema>
export type RecordedVerdict = z.infer<typeof recordedVerdictSchema>
export type ProposalStatus = z.infer<typeof proposalStatusSchema>
export type DraftInput = z.infer<typeof draftInputSchema>
export type Proposal = z.infer<typeof proposalSchema>

export function parentDigestOf({ parent }: Pick<Proposal, 'parent'>): string {
  return configurationDigest(parent.configuration)
}

/** False again once the first launch was refused. A result may exist, so a proposer learns no more. */
export function mayHaveRun({ history }: Pick<Proposal, 'history'>): boolean {
  const launched = history.filter(({ type }) => type === 'launch').length
  const refused = history.filter(({ type, to }) => type === 'not-started' && to === 'authorized')
  return launched > refused.length
}

/** Whoever brought a repeat of it proposed it too, and so can't approve or judge it either. */
export function isProposer({ proposer, sources }: Proposal, actor: Actor): boolean {
  return [proposer, ...sources.map((source) => source.proposer)].some((entry) =>
    isSameActor(entry, actor)
  )
}
