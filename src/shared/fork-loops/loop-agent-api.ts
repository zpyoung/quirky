import { z } from 'zod'
import type { LoopAgentsReport } from './loop-agent-report'
import { DISMISS_REASON_CHARS } from './loop-finding'

/** Served only by hosts with `LOOPS_AGENTS_RUNTIME_CAPABILITY`. */
export const LOOP_AGENT_CHANNELS = {
  agents: 'loops:agents',
  dismissFinding: 'loops:dismissFinding'
} as const

export const LoopAgentsParamsSchema = z.object({ loopId: z.string().min(1) }).strict()

export const LoopDismissFindingParamsSchema = z
  .object({
    loopId: z.string().min(1),
    findingId: z.string().min(1),
    reason: z.string().trim().min(1).max(DISMISS_REASON_CHARS)
  })
  .strict()
export type LoopDismissFindingParams = z.infer<typeof LoopDismissFindingParamsSchema>

export type LoopAgentApi = {
  agents: (loopId: string) => Promise<LoopAgentsReport>
  dismissFinding: (params: LoopDismissFindingParams) => Promise<LoopAgentsReport>
}
