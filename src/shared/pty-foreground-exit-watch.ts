import { z } from 'zod'
import type { RecognizedAgentProcess } from './agent-process-recognition'

const key = z.string().min(1).max(512)
const watchKey = { id: key, incarnationId: key, watchId: key }
export const ptyForegroundExitWatchSchema = z.discriminatedUnion('action', [
  z.object({ ...watchKey, action: z.literal('arm'), processName: key }),
  z.object({ ...watchKey, action: z.literal('wait') }),
  z.object({ ...watchKey, action: z.literal('cancel') })
])

export type PtyForegroundExitWatchRequest = z.infer<typeof ptyForegroundExitWatchSchema>
export type PtyForegroundExitWatchResult = 'armed' | 'exited' | 'retry' | null
export type ArmForegroundExitWatch = (
  agent: RecognizedAgentProcess['agent'],
  signal: AbortSignal
) => Promise<{ result: Promise<boolean> } | null>
