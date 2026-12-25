import { z } from 'zod'

export type EffectSettlement = {
  operationId: string
  kind: string
  status: 'succeeded' | 'failed' | 'unknown'
  result: unknown
}

export type EffectIntent = Pick<EffectSettlement, 'operationId' | 'kind'> & { payload: unknown }

export type StoredEffect = {
  operationId: string
  status: string
  payload: unknown
  result: unknown
}

const rawEffectRow = z.object({
  operation_id: z.string(),
  status: z.string(),
  payload_json: z.string(),
  result_json: z.string().nullable()
})

export function hydrateEffect(raw: unknown): StoredEffect | null {
  const row = rawEffectRow.optional().parse(raw)
  return row
    ? {
        operationId: row.operation_id,
        status: row.status,
        payload: JSON.parse(row.payload_json),
        result: row.result_json ? JSON.parse(row.result_json) : null
      }
    : null
}
