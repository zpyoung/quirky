import { z } from 'zod'

export const SOURCE_EXCERPT_MAX_LINES = 200

/** Lines of one of the two compared versions, for source that no diff on screen holds. */
export const SourceExcerptSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), firstLine: z.number(), lines: z.array(z.string()) }),
  /** One reason for a missing, withheld or unreadable file, so asking never confirms one exists. */
  z.object({ ok: z.literal(false) })
])
export type SourceExcerpt = z.infer<typeof SourceExcerptSchema>
