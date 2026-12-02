import { z } from 'zod'
import type { SharedSkillSource } from '../native-chat-shared-skills'
import { SessionId } from './structured-agent-session-identifiers'

// `agentSession.readSkillFile`: one SKILL.md from a native chat's current skill view, read on the
// host that owns the chat. The client names a path it was shown; the host answers only for a path
// that is in the session's view.

export const ReadSkillFileParams = z
  .object({
    sessionId: SessionId,
    path: z.string().min(1)
  })
  .strict()

export type AgentSessionReadSkillFileParams = z.infer<typeof ReadSkillFileParams>

export type AgentSessionReadSkillFileResult = {
  name: string
  path: string
  source?: SharedSkillSource
  content: string
  /** The SKILL.md was longer than the host's read cap, so `content` is its head. */
  truncated: boolean
}
