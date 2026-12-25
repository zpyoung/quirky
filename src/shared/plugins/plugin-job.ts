import { z } from 'zod'
import { workflowKey } from './workflow-key'

const revision = z.number().int().nonnegative()

export const lease = z.strictObject({ jobId: z.uuid(), token: z.uuid() })
export const jobCheckpoint = z.strictObject({
  lease,
  checkpoint: z.json(),
  status: z.enum(['queued', 'done', 'paused']),
  dueAt: revision.optional()
})
export const jobSchema = z.strictObject({
  jobId: z.uuid(),
  handler: workflowKey,
  version: revision.min(1),
  status: z.enum(['queued', 'running', 'paused', 'done', 'cancelled']),
  attempts: revision,
  checkpoint: z.json(),
  dueAt: revision
})
export type PluginJob = z.infer<typeof jobSchema>
