import { z } from 'zod'
import { runCostSchema } from '../contracts/pipelines-exports-v1'

/** What `run-status` says about the run. */
export const liveRunSchema = z.object({
  runId: z.string(),
  status: z.enum(['running', 'completed', 'stopped']),
  currentStageId: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable()
})
export const liveStageSchema = z.object({
  stageId: z.string(),
  name: z.string(),
  ordinal: z.number(),
  status: z.string(),
  attempts: z.number(),
  round: z.number(),
  pendingDecision: z.string().nullable()
})
export type LiveRun = z.infer<typeof liveRunSchema>
export type LiveStage = z.infer<typeof liveStageSchema>

export const liveRunCostSchema = z.object({
  runId: z.string(),
  cost: runCostSchema,
  /** Only stages with a known cost. They split the total, they don't add to it. */
  stages: z.array(z.object({ stageId: z.string(), cost: runCostSchema }))
})
export type LiveRunCost = z.infer<typeof liveRunCostSchema>

export const liveCheckSchema = z.object({
  memberId: z.string(),
  /** `local`, or a stable stand-in for another host, whose name can say who owns it. */
  hostId: z.string(),
  /** `stale` once the engine saw the workspace change, `skipped` when it held nothing to check. */
  outcome: z.enum(['verified', 'failed', 'stale', 'skipped', 'unverified']),
  attempt: z.number(),
  round: z.number(),
  /** The commit it ran on. Null when that isn't known, so the check proves nothing. */
  digest: z.string().nullable(),
  at: z.string()
})
export const liveVerificationSchema = z.object({
  stageId: z.string(),
  ordinal: z.number(),
  /** The check that the stage's gate asks for. Null when an owner or orchestrator decides. */
  check: z.string().nullable(),
  /** A reproduction test runs on the code from before the change, so later commits don't age it. */
  testsBaseline: z.boolean(),
  passedBy: z.enum(['gate', 'approved', 'accepted']).nullable(),
  /** An agent that may change files started here after the newest check, or no check ever ran. */
  hasNewerWork: z.boolean(),
  /** The newest evaluation only, one entry per member. */
  checks: z.array(liveCheckSchema)
})
export type LiveCheck = z.infer<typeof liveCheckSchema>
export type LiveVerification = z.infer<typeof liveVerificationSchema>
