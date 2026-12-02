import { z } from 'zod'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'

export type MobileSkillFileRead =
  | { kind: 'ready'; content: string; truncated: boolean }
  /** The chat's skill view no longer lists this file, or the host cannot read it. */
  | { kind: 'not-found' }
  /** No verdict: no answer, an error reply, an unreadable answer. Worth asking again. */
  | { kind: 'unreachable' }

const skillFileReplySchema = z.looseObject({
  content: z.string(),
  truncated: z.boolean().optional()
})

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'not_found'
  )
}

/** One SKILL.md from the chat's current skill view, read on the host that owns the chat. */
export async function readMobileSkillFile(
  source: MobileNativeChatVisualSource,
  path: string
): Promise<MobileSkillFileRead> {
  try {
    const reply = skillFileReplySchema.safeParse(
      await callAgentSession<unknown>(source.client, 'agentSession.readSkillFile', {
        sessionId: source.sessionId,
        path
      })
    )
    return reply.success
      ? { kind: 'ready', content: reply.data.content, truncated: reply.data.truncated === true }
      : { kind: 'unreachable' }
  } catch (error) {
    return isNotFound(error) ? { kind: 'not-found' } : { kind: 'unreachable' }
  }
}
