import { z } from 'zod'
import { operationOutcomeResult, pipelineToken, runsStartParams } from './pipelines-exports-v1'

/** What is known about the current stage's agent. Only `confirmed` says one is bound. */
export const launchStateSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('saved') }),
  z.strictObject({
    state: z.literal('pending'),
    stageId: pipelineToken,
    attempt: z.number().int().positive()
  }),
  z.strictObject({
    state: z.literal('confirmed'),
    stageId: pipelineToken,
    attempt: z.number().int().positive(),
    sessionId: z.string().min(1),
    hostId: z.string().min(1),
    workspaceId: z.string().min(1)
  }),
  z.strictObject({ state: z.literal('refused'), reason: z.string().max(512) }),
  z.strictObject({ state: z.literal('unknown'), reason: z.string().max(512) })
])

export type LaunchState = z.infer<typeof launchStateSchema>

const [committed, refused, pending, missing] = operationOutcomeResult.options

/** `operations.get` version 2: version 1 plus `launch` once a run is committed. */
export const operationOutcomeResultV2 = z.discriminatedUnion('status', [
  committed.extend({ launch: launchStateSchema }),
  refused,
  pending,
  missing
])

/** `runs.start` version 2: version 1 plus the full brief the owner reviewed. */
export const runsStartParamsV2 = runsStartParams.extend({
  workspace: z
    .string()
    .max(4110)
    .regex(/^(folder|worktree):.+$/),
  prompt: z.string().min(1).max(24_000)
})
