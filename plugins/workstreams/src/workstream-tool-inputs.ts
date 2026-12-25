import { z } from 'zod'
import { trackerRefSchema } from './contracts/work-start-v1'

export const createWorkstreamArgs = z.strictObject({
  name: z.string().min(1),
  goal: z.string().optional(),
  tracker: trackerRefSchema.optional(),
  workerCap: z.number().int().min(1).max(32).optional(),
  liaisonEnabled: z.boolean().optional(),
  operationId: z.string().min(1).optional(),
  launchOrchestrator: z.boolean().optional(),
  orchestratorAgent: z.string().min(1).optional(),
  initialRepos: z
    .array(
      z.strictObject({
        repoId: z.string().min(1),
        hostId: z.string().min(1).optional(),
        baseRef: z.string().min(1).optional(),
        label: z.string().min(1).optional()
      })
    )
    .optional(),
  attachedWorkspaces: z
    .array(
      z.strictObject({
        workspaceId: z.string().min(1),
        hostId: z.string().min(1),
        label: z.string().min(1),
        isFolder: z.boolean(),
        repoId: z.string().nullable().optional(),
        branch: z.string().nullable().optional()
      })
    )
    .optional()
})

export const setTrackerArgs = z.strictObject({
  id: z.string().min(1),
  expectedRevision: z.number().int().positive(),
  tracker: trackerRefSchema
})

export const attachMemberArgs = z.strictObject({
  id: z.string().min(1),
  expectedRevision: z.number().int().positive(),
  workspaceId: z.string().min(1),
  hostId: z.string().min(1),
  label: z.string().min(1),
  isFolder: z.boolean(),
  repoId: z.string().min(1).nullable().optional(),
  branch: z.string().nullable().optional(),
  workers: z
    .array(
      z.strictObject({
        sessionId: z.string().min(1),
        agent: z.string().min(1),
        model: z.string().nullable().optional(),
        startedAt: z.iso.datetime().optional()
      })
    )
    .optional()
})

export const requestDecisionArgs = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  operationId: z.string().min(1).optional(),
  floor: z.enum(['scope-change', 'irreversible']).optional(),
  options: z
    .array(z.object({ id: z.string(), label: z.string(), description: z.string().optional() }))
    .optional()
})

export const passDecisionArgs = z.object({
  id: z.string().min(1),
  decisionId: z.string().min(1)
})

export const settleDecisionArgs = z.object({
  id: z.string().min(1),
  decisionId: z.string().min(1),
  optionId: z.string().nullable().optional(),
  text: z.string().nullable().optional(),
  precedentId: z.string().nullable().optional()
})

export const setSummaryArgs = z.object({
  id: z.string().min(1),
  stand: z.string().min(1),
  next: z.string().min(1),
  risks: z.string().nullable().optional(),
  reason: z.string().min(1)
})
