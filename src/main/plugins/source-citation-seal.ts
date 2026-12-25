import { z } from 'zod'
import { citedLines } from '../../shared/plugins/source-citations'
import { sealedHandles, type SealedHandles } from './sealed-handle'

const sealedCitation = z.strictObject({
  citation: citedLines,
  /** What the cited lines said, so an edit somewhere else in the file doesn't matter. */
  linesDigest: z.string().regex(/^[a-f0-9]{64}$/)
})
export type SourceCitationSeals = SealedHandles<z.infer<typeof sealedCitation>>

export const sourceCitationSeals = (keyFile: string): SourceCitationSeals =>
  sealedHandles(keyFile, 'source-citation', sealedCitation)
