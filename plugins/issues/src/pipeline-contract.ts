import { z } from 'zod'

// Consumer schemas for the Pipelines v1 exports. Keep references opaque to the tracker.
export const pipelineToken = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
export const pipelineDefinition = z.strictObject({
  id: pipelineToken,
  revision: z.number().int().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})

export const pipelineReceipt = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('committed'),
    operationId: pipelineToken,
    reference: z.strictObject({
      kind: z.literal('pipeline-run'),
      runId: pipelineToken,
      scopeId: pipelineToken.optional()
    })
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: pipelineToken,
    reason: z.string().max(512).optional()
  }),
  z.strictObject({ status: z.enum(['pending', 'missing']), operationId: pipelineToken })
])

export const pipelineOutcome = pipelineReceipt.transform((receipt) =>
  receipt.status === 'committed'
    ? { ...receipt, reference: JSON.stringify(receipt.reference) }
    : receipt
)

const label = z.string().max(300)
export const pipelineResource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('one-off'), workstreamId: pipelineToken, label }),
  z.strictObject({ kind: z.literal('workstream'), workstreamId: pipelineToken, label }),
  z.strictObject({ kind: z.literal('todo'), todoId: pipelineToken, label }),
  z.strictObject({ kind: z.literal('bot-item'), itemId: pipelineToken, label })
])
