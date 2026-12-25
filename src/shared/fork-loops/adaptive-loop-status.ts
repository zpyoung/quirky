import { z } from 'zod'

/** What an adaptive loop's goal looks like now. Only `verified` claims that it was met. */
export const AdaptiveLoopStatusSchema = z.enum([
  'working',
  'checking',
  'waiting',
  'healthy',
  'decision',
  'blocked',
  'paused',
  'best-effort',
  'result-unknown',
  'verified',
  'stopped'
])
export type AdaptiveLoopStatus = z.infer<typeof AdaptiveLoopStatusSchema>
