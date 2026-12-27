import { z } from 'zod'
import { projectScope } from '../plugins/project-catalog'
import { TRACE_LIMITS } from '../trace-observation'

const PAGE_EVENTS = 256

const agent = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Name one agent, such as pi')
const workspaceIds = z.array(z.string().min(1).max(4096)).max(256)
const collection = z.string().min(1).max(64)
const page = {
  collection: collection.optional(),
  run: z.string().min(1).max(128).optional(),
  cursor: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(PAGE_EVENTS).default(PAGE_EVENTS)
}

export const TraceObservationScopeParams = z.strictObject({ project: projectScope, agent })

export const TraceObservationEnableParams = TraceObservationScopeParams.extend({
  workspaces: workspaceIds.min(1).nullable().default(null),
  branches: z.array(z.string().min(1).max(1024)).min(1).max(256).nullable().default(null),
  holdouts: workspaceIds.default([]),
  exportTo: z.array(z.string().min(1).max(128)).max(16).default([]),
  maxAgeDays: z
    .number()
    .int()
    .min(TRACE_LIMITS.maxAgeDays.minimum)
    .max(TRACE_LIMITS.maxAgeDays.maximum)
    .default(TRACE_LIMITS.maxAgeDays.default),
  maxBytes: z
    .number()
    .int()
    .min(TRACE_LIMITS.maxBytes.minimum)
    .max(TRACE_LIMITS.maxBytes.maximum)
    .default(TRACE_LIMITS.maxBytes.default)
})

export const TraceObservationStatusParams = z.strictObject({ project: projectScope.optional() })

/** `offer` is what the producer's build can send, as `TrajectoryCapabilities`. */
export const TraceObservationOpenParams = z.object({ offer: z.unknown() })

// Unknown on purpose: a schema error here could repeat what the producer sent.
export const TraceObservationIngestParams = z.object({
  collection,
  events: z.array(z.unknown()).max(PAGE_EVENTS)
})

/** One chat, or a project and agent. An agent's session gets only its own project. */
export const TraceObservationCostParams = z.strictObject({
  session: z.string().min(1).max(256).optional(),
  project: projectScope.optional(),
  agent: agent.optional(),
  collection: collection.optional()
})

const outputName = z.string().min(1).max(1024)

/** The person's pin/deny attestation for one collection, at the revision they saw. */
export const TraceObservationSetRetentionControlParams = z.strictObject({
  project: projectScope,
  agent,
  collection: collection.optional(),
  session: z.string().min(1).max(256).optional(),
  branch: z.string().min(1).max(1024),
  pinnedOutputs: z.array(outputName).max(256),
  deniedOutputs: z.array(outputName).max(256),
  expectedRevision: z.number().int().nonnegative()
})

export const TraceObservationClearRetentionControlParams = z.strictObject({
  project: projectScope,
  agent,
  collection: collection.optional(),
  session: z.string().min(1).max(256).optional(),
  expectedRevision: z.number().int().nonnegative()
})

export const TraceObservationRetentionControlParams = z.strictObject({
  project: projectScope,
  agent,
  collection: collection.optional(),
  session: z.string().min(1).max(256).optional()
})

/** A session names no agent and at most its own project. A person names both. */
export const TraceObservationReadParams = z.strictObject({
  project: projectScope.optional(),
  agent: agent.optional(),
  ...page
})
