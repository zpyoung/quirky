import { z } from 'zod'

const workspaceId = z.string().regex(/^T[A-Z0-9]{1,31}$/)
const channelId = z.string().regex(/^[CG][A-Z0-9]{1,31}$/)
const userId = z.string().regex(/^[UW][A-Z0-9]{1,31}$/)

export const SlackBindingInput = z
  .object({
    workspaceId,
    channelId,
    allowedUsers: z.array(userId).max(100)
  })
  .strict()

export const SlackBindingSchema = SlackBindingInput.extend({
  id: z.uuid(),
  startsAt: z.number().int().nonnegative()
})

export type BotSlackBinding = z.infer<typeof SlackBindingSchema>
export type BotSlackBindingInput = z.infer<typeof SlackBindingInput>
export type BotSlackConnection = { workspaceId: string; ownerUserId: string; botUserId: string }
export type BotSlackSettings = {
  binding: BotSlackBinding | null
  connections: BotSlackConnection[]
}
