import { z } from 'zod'
import { DEVICE_ROW_MAX_LENGTH } from '../../device-store/device-rows'

export const BRIDGE_DEVICE_ROW_VERB = 'native.store.row'

const table = z.enum(['cache', 'draft'])
const key = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9:-]+$/)
const value = z.base64().max(DEVICE_ROW_MAX_LENGTH).nullable()

export const deviceRowParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), table, key }),
  z.strictObject({ action: z.literal('write'), table, key, value })
])

export const deviceRowReadSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ok'), values: z.array(value).length(1) }),
  z.strictObject({ status: z.literal('unavailable') })
])

export const deviceRowWriteSchema = z.union([
  z.strictObject({ written: z.literal(true) }),
  z.strictObject({
    written: z.literal(false),
    refusal: z.enum(['too-large', 'over-cap', 'unavailable'])
  })
])
