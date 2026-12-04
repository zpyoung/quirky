import { z } from 'zod'
import { openEnum } from '../zod-salvage'
import type { LiaisonSummaryVersion } from './liaison-summary-types'

export const LIAISON_SUMMARY_VERSION_CAP = 50
export const LIAISON_SUMMARY_PART_MAX = 600
export const LIAISON_SUMMARY_REASON_VALUES = [
  'first-report',
  'report',
  'milestone',
  'asked'
] as const
export const LIAISON_SUMMARY_CALLER_REASON_VALUES = ['report', 'milestone', 'asked'] as const

const liaisonSummaryReasonSchema = openEnum(LIAISON_SUMMARY_REASON_VALUES, 'report')

// loose objects keep fields a newer build wrote when an older build rewrites the record
export const liaisonSummaryVersionSchema: z.ZodType<LiaisonSummaryVersion, unknown> = z.looseObject(
  {
    version: z.number().int().min(1),
    whereThingsStand: z.string(),
    next: z.string(),
    risks: z.string(),
    reason: liaisonSummaryReasonSchema,
    writtenAt: z.string()
  }
)

const summaryPart = z.string().trim()

/** The three parts a caller writes: required stand and next, optional risks, each within the part limit. */
export const liaisonSummaryInputSchema = z.object({
  whereThingsStand: summaryPart.min(1).max(LIAISON_SUMMARY_PART_MAX),
  next: summaryPart.min(1).max(LIAISON_SUMMARY_PART_MAX),
  risks: summaryPart.max(LIAISON_SUMMARY_PART_MAX).default('')
})
