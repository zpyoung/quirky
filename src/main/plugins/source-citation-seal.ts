import { z } from 'zod'
import { citedLines } from '../../shared/plugins/source-citations'
import { sealedReferences, type SealedReferences } from './sealed-reference'

const sealedCitation = z.strictObject({
  citation: citedLines,
  /** What the cited lines said, so an edit somewhere else in the file doesn't matter. */
  linesDigest: z.string().regex(/^[a-f0-9]{64}$/)
})
export type SourceCitationSeals = SealedReferences<z.infer<typeof sealedCitation>>

export const sourceCitationSeals = (keyFile: string): SourceCitationSeals =>
  sealedReferences(keyFile, 'source-citation', sealedCitation)
