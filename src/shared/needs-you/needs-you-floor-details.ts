import { z } from 'zod'

const detailText = z.string().trim().min(1).max(2000).optional()

export const floorReviewDetailsSchema = z.object({
  why: detailText,
  evidence: detailText,
  consequence: detailText,
  recovery: detailText
})

export type FloorReviewDetails = z.infer<typeof floorReviewDetailsSchema>
