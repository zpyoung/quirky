import { z } from 'zod'
import { projectScope } from './project-catalog'

const usageKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)

export const agentUsageQualitySchema = z.enum(['reported', 'estimated', 'partial', 'unavailable'])

export const agentUsageSampleSchema = z.strictObject({
  sampleId: usageKey,
  cursor: usageKey,
  sessionId: usageKey,
  projectKey: projectScope,
  workspaceId: z.string().max(4110).nullable(),
  agent: z.string().max(128).nullable(),
  model: z.string().max(256).nullable(),
  revision: z.number().int().nonnegative(),
  capturedAt: z.number().int().nonnegative(),
  micros: z
    .string()
    .regex(/^-?\d+$/)
    .max(32)
    .nullable(),
  currency: z.string().min(1).max(16).nullable(),
  quality: agentUsageQualitySchema
})

export const agentUsageChangesParams = z.strictObject({
  projectKey: projectScope,
  cursor: usageKey.optional(),
  limit: z.number().int().min(1).max(100).default(50)
})

export const agentUsageChangesResult = z.strictObject({
  items: z.array(agentUsageSampleSchema).max(100),
  cursor: usageKey.nullable()
})

export const agentUsageSessionParams = z.strictObject({
  projectKey: projectScope,
  sessionId: usageKey
})

export const agentUsageSessionResult = z.strictObject({
  sessionId: usageKey,
  samples: z.array(agentUsageSampleSchema).max(500),
  coverage: z.enum(['complete', 'partial', 'unavailable'])
})

export type AgentUsageSample = z.infer<typeof agentUsageSampleSchema>
export type AgentUsageChangesQuery = z.infer<typeof agentUsageChangesParams>
export type AgentUsageChangesResult = z.infer<typeof agentUsageChangesResult>
export type AgentUsageSessionQuery = z.infer<typeof agentUsageSessionParams>
export type AgentUsageSessionResult = z.infer<typeof agentUsageSessionResult>
