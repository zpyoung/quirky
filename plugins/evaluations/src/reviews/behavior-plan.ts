import { z } from 'zod'
import { HOLDOUT_FLOOR } from '../dataset/family-partitions'
import { behaviorRecordSchema, comparerSchema } from './behavior-record'

const percent = z.number().min(0).max(100)

export const behaviorEntrySchema = z.strictObject({
  /** The digest of the participant inputs it was made from. */
  input: z.string().regex(/^[0-9a-f]{64}$/),
  /** Null when nobody measured it. It is never zero. */
  preparedMs: z.number().int().nonnegative().nullable(),
  answer: behaviorRecordSchema
})

/** What only a comparison with behaviour records fixes before it starts. */
export const behaviorPlanSchema = z.strictObject({
  /** Who reviews. People, agents and scripts are never compared with each other. */
  cohort: z.enum(['agents', 'people', 'scripted']),
  records: z
    .strictObject({
      comparer: comparerSchema,
      extractorVersion: z.number().int().positive(),
      /** One for each case. A stored plan keeps them apart, so here they can be missing. */
      entries: z.array(behaviorEntrySchema).max(200)
    })
    .refine(({ entries }) => new Set(entries.map(({ input }) => input)).size === entries.length, {
      path: ['entries'],
      message: 'must hold one record for each case'
    })
    .refine(
      ({ comparer, entries }) => entries.every(({ answer }) => answer.comparer === comparer),
      {
        path: ['comparer'],
        message: 'must be the one that made every record'
      }
    ),
  /** When the records helped. Meeting it changes no setting. */
  promotion: z.strictObject({
    minFamilies: z.number().int().min(HOLDOUT_FLOOR.families).max(1000),
    /** Of the planned reviews, for the reviewer that finished fewer. */
    maxIncompletePercent: percent,
    /** In percentage points. */
    minRecallGain: percent,
    /** In percentage points. */
    maxCleanFalsePositiveRise: percent,
    /** For each review, with all of the preparation. */
    maxAddedMinutes: z.number().min(0).max(1000),
    /** Null when cost decides nothing. */
    maxAddedCostPercent: z.number().min(0).max(10_000).nullable(),
    /** Of the decided claims by the reviewer with the records. */
    maxWrongClaims: percent
  })
})

export type BehaviorPlan = z.infer<typeof behaviorPlanSchema>
export type BehaviorEntry = z.infer<typeof behaviorEntrySchema>
