// The chats a change to a plugin would stop, as the host names them.

import { z } from 'zod'

/** One agent of a plugin (`agentId` is the id its plugin declares), all of a plugin's, or all. */
export const pluginAgentChatTargetSchema = z.strictObject({
  pluginKey: z.string().min(1).optional(),
  agentId: z.string().min(1).optional()
})

export type PluginAgentChatTarget = z.infer<typeof pluginAgentChatTargetSchema>

/** A chat whose plugin agent has a turn running or waiting on an answer. */
export type RunningPluginAgentChat = {
  sessionId: string
  agentName: string
  /** Empty for a chat with no name and no prompt yet. */
  title: string
}
