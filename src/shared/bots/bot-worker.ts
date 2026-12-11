import { z } from 'zod'

export const botWorkerSchema = z.object({
  botId: z.string(),
  chatId: z.string(),
  itemId: z.string().nullable(),
  hostId: z.string(),
  worktreeId: z.string(),
  agent: z.string(),
  origin: z.enum(['owner', 'outsider']),
  createdAt: z.number(),
  paneKey: z.string(),
  sessionId: z.string().nullable()
})

export type BotWorker = z.infer<typeof botWorkerSchema>
