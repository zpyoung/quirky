import { z } from 'zod'

const nonEmpty = z.string().min(1)

/** An agent the avatar may read, message or interrupt. */
export const AgentTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('chat'), sessionId: nonEmpty }),
  z.strictObject({ kind: z.literal('terminal'), handle: nonEmpty }),
  z.strictObject({ kind: z.literal('worker'), runId: nonEmpty, workerId: nonEmpty })
])

/** Where a question waiting for an answer came from. */
export const QuestionSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inbox-item'), itemId: nonEmpty }),
  z.strictObject({
    kind: z.literal('heimdall-question'),
    watcherId: nonEmpty,
    messageId: nonEmpty
  }),
  z.strictObject({
    kind: z.literal('heimdall-escalation'),
    watcherId: nonEmpty,
    escalationId: nonEmpty
  }),
  z.strictObject({ kind: z.literal('orchestration-gate'), gateId: nonEmpty }),
  z.strictObject({ kind: z.literal('agent-question'), sessionId: nonEmpty, requestId: nonEmpty })
])

export type AgentTarget = z.infer<typeof AgentTargetSchema>
export type QuestionSource = z.infer<typeof QuestionSourceSchema>

/** What the gate learns about an agent's user before an avatar message may interrupt them. */
export type AvatarAgentPresence = {
  /** Epoch ms of the target's last input from a person, or null when it has none. */
  lastPersonInputAt: number | null
  /** A client reported you viewing the target within `AVATAR_FOCUS_TTL_MS`. */
  focused: boolean
}

/** An agent message holds for you when its target's user typed within this window. */
export const AVATAR_USER_TALKING_WINDOW_MS = 300_000

/** How long a client's focus report on an agent counts. */
export const AVATAR_FOCUS_TTL_MS = 120_000

/** First line of every message the avatar sends an agent, so the agent knows who is speaking. */
export const AVATAR_MESSAGE_HEADER = 'From your avatar:'

/** How every bot's header line starts, so a reader can tell a bot's message from the avatar's. */
export const BOT_MESSAGE_HEADER_PREFIX = 'From your bot '

/** First line of every message a bot sends an agent, matching the avatar's so you can tell them apart. */
export function botMessageHeader(name: string): string {
  return `${BOT_MESSAGE_HEADER_PREFIX}${name}:`
}

/** Last line of a verified hold card; updated clients strip it, old clients show it. */
export const AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE = 'Approve this from an updated Quirky.'

/**
 * The hold text without the notice that tells an old client to approve elsewhere. Only a verified
 * hold ends with it, so any other text comes back unchanged.
 */
export function withoutOldClientLine(question: string): string {
  const lines = question.split('\n')
  return lines.at(-1) === AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE
    ? lines.slice(0, -1).join('\n').trimEnd()
    : question
}
