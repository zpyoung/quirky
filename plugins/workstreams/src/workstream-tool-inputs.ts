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
