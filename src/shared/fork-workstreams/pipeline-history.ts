import { z } from 'zod'

const count = z.number().int().nonnegative()
const id = z.string().min(1).max(256)
const time = z.string().max(64)
export const historyCost = z.strictObject({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  micros: z.string().regex(/^\d+$/).nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})
export type HistoryCost = z.infer<typeof historyCost>
export const historyUsage = z.strictObject({
  sampleId: id,
  revision: count,
  capturedAt: count,
  micros: count,
  currency: z.string().regex(/^[A-Z]{3}$/),
  quality: z.enum(['reported', 'estimated'])
})
export type HistoryUsage = z.infer<typeof historyUsage>
export const historyAttempt = z.strictObject({
  attempt: count.nullable(),
  sessionId: id,
  memberId: id.nullable(),
  role: z.enum(['work', 'check', 'fix']),
  round: count.nullable(),
  agent: id,
  model: id.nullable(),
  startedAt: time,
  endedAt: time.nullable(),
  outcome: z.enum(['pass', 'fail', 'ended', 'active']),
  usage: z.array(historyUsage)
})
export const historyDecision = z.strictObject({
  id,
  kind: id,
  state: id,
  at: time,
  by: z.enum(['user', 'liaison']).nullable(),
  optionId: id.nullable(),
  round: count.nullable()
})
export const historyGate = z.strictObject({
  memberId: id,
  outcome: id,
  diagnostic: z.string().max(1024),
  attempt: count,
  round: count,
  at: time
})
export const historyStage = z.strictObject({
  stageId: id,
  status: id,
  attempts: count,
  round: count,
  openedAt: time.nullable(),
  finishedAt: time.nullable(),
  sessions: z.array(historyAttempt),
  decisions: z.array(historyDecision),
  checks: z.array(historyGate)
})
export const historyMetadata = z.strictObject({
  definition: z.strictObject({
    kind: z.literal('snapshot'),
    id: z.string().regex(/^[a-f0-9]{64}$/)
  }),
  revision: count,
  finishedAt: time.nullable(),
  archivedAt: time.nullable(),
  coverage: z.enum(['complete', 'partial'])
})
export const historyRun = historyMetadata.extend({
  runId: id,
  workstreamId: id,
  status: z.enum(['running', 'completed', 'stopped']),
  startedAt: time,
  updatedAt: time,
  stages: z.array(historyStage)
})
export type HistoryRun = z.infer<typeof historyRun>
export type HistoryStage = z.infer<typeof historyStage>
export const historyDelta = z.strictObject({ sequence: count, runs: z.array(historyRun).max(2) })
export const MAX_HISTORY_PENDING = 64
export const pipelineHistorySchema = z
  .object({
    sequence: count,
    pending: z.array(historyDelta).max(MAX_HISTORY_PENDING),
    partial: z.boolean(),
    overflow: z.boolean(),
    definition: historyMetadata.shape.definition.optional()
  })
  .refine(({ sequence, pending }) =>
    pending.every((d, i) => d.sequence === sequence - pending.length + i + 1)
  )
export type HistoryState = z.infer<typeof pipelineHistorySchema>
