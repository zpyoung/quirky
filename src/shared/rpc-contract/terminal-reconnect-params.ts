import { z } from 'zod'

export const TerminalMobileReopenId = z.string().uuid()
export const TerminalOutputResumeCursor = z.object({
  token: z.string().uuid(),
  seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
})
