import { z } from 'zod'
import { projectScope } from './project-catalog'

export const workflowKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const count = z.number().int().nonnegative()
const version = count.min(1)
export const lease = z.strictObject({ jobId: z.uuid(), token: z.uuid() })
export const jobSchema = z.strictObject({
  jobId: z.uuid(),
  handler: workflowKey,
  version,
  status: z.enum(['queued', 'running', 'paused', 'done', 'cancelled']),
  attempts: count,
  checkpoint: z.json(),
  dueAt: count
})
export type PluginJob = z.infer<typeof jobSchema>
export const jobCheckpointParams = z.strictObject({
  lease,
  checkpoint: z.json(),
  status: z.enum(['queued', 'done', 'paused']),
  dueAt: count.optional()
})
export const documentSchema = z
  .record(z.string(), z.json())
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 65536,
    'payload_too_large'
  )

const occurrenceKey = z.strictObject({
  projectKey: projectScope,
  operationId: workflowKey,
  occurrence: workflowKey,
  attempt: version
})
const signalType = z.strictObject({ name: workflowKey, version })
export const jobWaitParams = z.strictObject({
  lease,
  checkpoint: z.json(),
  wait: occurrenceKey.extend({ signal: signalType, deadline: count.optional() })
})
export const jobWaitResult = z.strictObject({
  job: jobSchema,
  state: z.enum(['waiting', 'woken'])
})
export const jobSignalParams = occurrenceKey.extend({
  signal: signalType,
  payload: documentSchema,
  expiresAt: count.optional()
})
export const jobSignalResult = z.strictObject({ state: z.enum(['stored', 'woken', 'closed']) })
export const jobWake = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('signal'),
    key: occurrenceKey,
    signal: signalType,
    payload: documentSchema,
    receivedAt: count
  }),
  z.strictObject({ kind: z.literal('timeout'), key: occurrenceKey, deadline: count })
])
export type JobOccurrenceKey = z.infer<typeof occurrenceKey>
export type JobSignalType = z.infer<typeof signalType>
export type JobWake = z.infer<typeof jobWake>
