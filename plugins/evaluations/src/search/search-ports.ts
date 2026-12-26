import { z } from 'zod'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  candidateRefSchema,
  epochMsSchema,
  revisionRefSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import type { LaunchReply, TrialProgress } from '../experiments/trial-ports'
import type { DeliveredDraft } from './attempt-events'
import type { DigestArtifact } from './draft-validation'
import { requestLimitsSchema, type SearchPolicy } from './search-policy'
import type { DevelopmentScore } from './search-score'
import { workerBriefSchema } from './worker-brief'

const requestFields = {
  operationId: tokenSchema,
  /** Where the work has to stop. We also look, but only now and then. */
  limits: requestLimitsSchema,
  /** The receiver refuses to start after this. */
  expiresAt: epochMsSchema
}

export const draftRequestSchema = z.strictObject({
  kind: z.literal('draft'),
  ...requestFields,
  /** The only part that the worker itself may see, next to the artifact. */
  brief: workerBriefSchema,
  model: tokenSchema,
  /** An empty place of its own for each request. */
  scratchId: tokenSchema
})

const scoreRequestSchema = z.strictObject({
  kind: z.literal('score'),
  ...requestFields,
  attemptId: tokenSchema,
  candidate: candidateRefSchema,
  /** What the score has to repeat. Only the development cases of the dataset may be used. */
  baselineDigest: sha256Schema,
  dataset: revisionRefSchema,
  developmentDigest: sha256Schema,
  scoring: revisionRefSchema,
  environment: sha256Schema
})

export const searchRequestSchema = z.discriminatedUnion('kind', [
  draftRequestSchema,
  scoreRequestSchema
])

export type DraftRequest = z.infer<typeof draftRequestSchema>
export type ScoreRequest = z.infer<typeof scoreRequestSchema>
export type SearchRequest = z.infer<typeof searchRequestSchema>

type ScoreOutput = { score: JsonValue }
export type SearchOutput = DeliveredDraft | ScoreOutput

export type SearchProgress<Output> =
  | Exclude<TrialProgress, { status: 'ended' }>
  | (Extract<TrialProgress, { status: 'ended' }> & {
      /** Null when the work ended without a result. Say `running` while one may still come. */
      output: Output | null
    })

/** A thrown error or a lost answer says nothing about what happened. */
export type SearchService<Request, Output> = {
  /** Only `measured` when agents really did the work. A baseline of the other nature is refused. */
  readonly nature: DevelopmentScore['nature']
  /** True only when no work can pass its `limits`, even while nobody looks. */
  readonly enforcesLimits: boolean
  /** Asked before anything new is sent once `start` said that the service is unavailable. */
  isAvailable(): Promise<boolean>
  /** One operation ID starts, and is paid, at most once: a repeat gets the first saved answer. */
  start(request: Request, artifact: JsonValue): Promise<LaunchReply>
  /** `missing` doesn't prove that nothing will start: the request may still be on its way. */
  find(operationId: string): Promise<LaunchReply | { status: 'missing' }>
  observe(reference: string): Promise<SearchProgress<Output>>
  /** Takes the operation ID of the start, and is safe to repeat. `ended` means nothing runs. */
  stop(operationId: string, reference: string): Promise<{ ended: boolean }>
}

export type SearchPorts = {
  /** Starts a fresh agent on the parent's artifact. Its reference is that agent's session ID. */
  worker: SearchService<DraftRequest, DeliveredDraft>
  /** Independent of every worker. */
  scorer: SearchService<ScoreRequest, ScoreOutput>
  digestArtifact: DigestArtifact
}

/** Looked at again before each request, because a restart can bring another service version. */
export function keepsBounds(
  { bounds }: SearchPolicy,
  { worker, scorer }: Pick<SearchPorts, 'worker' | 'scorer'>
): boolean {
  return bounds !== 'enforced' || (worker.enforcesLimits && scorer.enforcesLimits)
}
