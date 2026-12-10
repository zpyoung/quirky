import { z } from 'zod'
import { MAX_CONFIGURED_TERMINALS } from '../terminal-limit-policy'

export const TerminalDaemonRestartSeveredParams = z.object({
  pid: z.number().int().positive(),
  linuxStartTicks: z.string().min(1).max(32),
  bootId: z.string().min(1).max(64)
})

export const TerminalLimitUpdateParams = z.strictObject({
  maxTerminals: z.number().int().min(1).max(MAX_CONFIGURED_TERMINALS),
  daemonNonce: z.string().min(1).max(64)
})
