import { z } from 'zod'
import type {
  BudgetAmount,
  BudgetGrantContent,
  BudgetLimits,
  BudgetRecord,
  BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import { agentUsageQualitySchema } from '../../shared/plugins/agent-usage'

const AmountSchema = z.number().int().nonnegative()
const MaybeAmountSchema = AmountSchema.nullable()
const AmountsSchema = z.object({ costMicros: MaybeAmountSchema, activeMs: MaybeAmountSchema })
const DimensionSchema = z.enum(['costMicros', 'activeMs'])
const BoundKindSchema = z.enum(['enforced', 'estimate', 'none'])

const RecordSchema: z.ZodType<BudgetRecord> = z.object({
  request: z.object({
    opId: z.string(),
    digest: z.string(),
    allowanceId: z.string(),
    kind: z.enum([
      'worker',
      'reviewer',
      'referee',
      'evaluator',
      'check',
      'tool',
      'retry',
      'correction',
      'reset',
      'nested-run'
    ]),
    pool: z.enum(['work', 'final']),
    round: z.string().nullable(),
    slots: z.number().int().positive(),
    uses: z.object({ iterations: AmountSchema.optional(), resets: AmountSchema.optional() }),
    metered: z.boolean(),
    bound: AmountsSchema,
    boundKind: z.object({ costMicros: BoundKindSchema, activeMs: BoundKindSchema })
  }),
  order: z.number(),
  state: z.enum(['reserved', 'dispatched', 'uncertain', 'settled', 'released']),
  readings: z.record(
    z.string(),
    z.object({
      costMicros: MaybeAmountSchema,
      quality: agentUsageQualitySchema,
      final: z.boolean(),
      based: z.boolean()
    })
  ),
  activeMs: MaybeAmountSchema,
  assumed: AmountsSchema.nullable(),
  reconciled: z.boolean(),
  overruns: z.array(z.object({ allowanceId: z.string(), dimension: DimensionSchema })),
  anomaly: z.literal('charged-after-release').nullable()
})

const SourceSchema = z.object({ opId: z.string(), highWaterMicros: MaybeAmountSchema })

const GrantSubjectFields = {
  allowanceId: z.string(),
  via: z.string(),
  at: z.number()
}

/** Keys in the SDK's order, because it compares a repeated grant with the stored one as text. */
const GrantSchema: z.ZodType<BudgetGrantContent & { at: number }> = z.discriminatedUnion('kind', [
  z.object({
    grantId: z.string(),
    kind: z.literal('limit'),
    ...GrantSubjectFields,
    dimension: z.enum(['costMicros', 'activeMs', 'iterations', 'resets', 'concurrency']),
    from: MaybeAmountSchema,
    to: MaybeAmountSchema
  }),
  z.object({
    grantId: z.string(),
    kind: z.literal('final-reserve'),
    ...GrantSubjectFields,
    dimension: DimensionSchema,
    from: MaybeAmountSchema,
    to: MaybeAmountSchema
  }),
  z.object({
    grantId: z.string(),
    kind: z.literal('strict'),
    ...GrantSubjectFields,
    dimension: DimensionSchema,
    from: z.boolean(),
    to: z.boolean()
  }),
  z.object({
    grantId: z.string(),
    kind: z.literal('accept-unmeasured'),
    ...GrantSubjectFields,
    opId: z.string(),
    assumedMicros: MaybeAmountSchema,
    assumedActiveMs: MaybeAmountSchema.optional()
  })
])

/** Work that costs no money says so, instead of reading as a cost nobody measured. */
export function isFree({ request, readings }: BudgetRecord): boolean {
  return !request.metered && Object.keys(readings).length === 0
}

export function isUnmeasured(record: BudgetRecord, dimension: BudgetAmount): boolean {
  if (dimension === 'activeMs') {
    return record.activeMs === null
  }
  const readings = Object.values(record.readings)
  return !isFree(record) && (readings.length === 0 || readings.some(({ final }) => !final))
}

/** Usage accepted as unknown while nothing limited it needs an amount once something does. */
export function underLimits(record: BudgetRecord, limits: BudgetLimits): BudgetRecord {
  const isOpen = (['costMicros', 'activeMs'] as const).some(
    (dimension) =>
      limits[dimension] !== undefined &&
      record.assumed?.[dimension] === null &&
      isUnmeasured(record, dimension)
  )
  return isOpen && record.state === 'settled' ? { ...record, state: 'uncertain' } : record
}

/** A row that can't be read throws: spending that is there but unreadable must not count as none. */
export function budgetRecordFromJson(text: string): BudgetRecord {
  return RecordSchema.parse(JSON.parse(text))
}

export function budgetSourceFromJson(text: string): BudgetState['sources'][string] {
  return SourceSchema.parse(JSON.parse(text))
}

export function budgetGrantFromJson(text: string): BudgetGrantContent & { at: number } {
  return GrantSchema.parse(JSON.parse(text))
}
