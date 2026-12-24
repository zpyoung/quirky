import { z } from 'zod'
import { NonEmpty } from './avatar-verb-arg-schemas'

export const AvatarAgentListArgs = z
  .object({
    worktree: NonEmpty.optional(),
    state: z.enum(['working', 'blocked', 'waiting', 'done', 'unconfirmed']).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(50).optional()
  })
  .strict()

/** An in-process listing request; the avatar RPC adapter removes it before contacting a host. */
export const AvatarAgentListRequest = AvatarAgentListArgs.extend({
  avatarAgentList: z.literal(true)
})
