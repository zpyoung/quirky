import { randomUUID } from 'node:crypto'
import { selectStructuredAgentContextUsage } from '../../shared/structured-agent-session-context-usage'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/structured-agent-session-mutation'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import {
  AVATAR_RUNTIME_CALLER_KEY,
  AVATAR_WAKE_CALLER_KEY,
  type AvatarSessionHost
} from './avatar-runtime-ports'
import type { AvatarJournalPage } from './avatar-turn-reading'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'

const AVATAR_TAIL_ITEMS = 40

export type AvatarHostTurnResult = { ok: true } | { ok: false; reason: string }

/** A new id for a host send or clear; for a send it is also the message's `clientMessageId`. */
export function mintAvatarOperationId(now: number): string {
  return createStructuredAgentSessionOperationId(randomUUID, now)
}

/** The newest rows of the avatar's own chat, without its subagents' rows crowding them out. */
export async function readAvatarTail(
  host: AvatarSessionHost,
  sessionId: string
): Promise<AvatarJournalPage> {
  const result = await host.history(
    { sessionId, direction: 'tail', limit: AVATAR_TAIL_ITEMS },
    'own-agent'
  )
  return result.page
}

/** Idle and nothing of yours queued, so a host turn can't merge with your message. */
export async function avatarSessionIdle(
  host: AvatarSessionHost,
  sessionId: string
): Promise<boolean> {
  if (await host.isWorking(sessionId)) {
    return false
  }
  const result = await host.history({ sessionId, direction: 'tail', limit: 1 }, 'own-agent')
  return (result.page.queuedMessages?.length ?? 0) === 0
}

/** How full the chat's context is, 0-100, from the whole journal since the last clear; 0 when unknown or unreadable. */
export async function avatarContextPercent(
  host: AvatarSessionHost,
  sessionId: string,
  warn: (message: string, fields: Record<string, unknown>) => void
): Promise<number> {
  try {
    const options = await host.readOptions(sessionId)
    return selectStructuredAgentContextUsage([], options.contextUsage?.current)?.percentage ?? 0
  } catch (error) {
    warn('the avatar context could not be measured', {
      sessionId,
      error: error instanceof Error ? error.message : String(error)
    })
    return 0
  }
}

/**
 * Sends `text` as a turn from the host, never as yours: it goes through `host.send` under the
 * wake caller with no `userSend`, fenced to the current conversation, handed over at once.
 * `operationId` becomes the message's `clientMessageId`.
 */
export async function sendAvatarHostTurn(
  host: AvatarSessionHost,
  sessionId: string,
  text: string,
  operationId: string
): Promise<AvatarHostTurnResult> {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
  // a host turn is never yours: on Mercury it runs only as metered unattended work
  mercuryDispatchOrigins.mark(
    { sessionId, messageId: operationId, body },
    { kind: 'unattended', actor: 'avatar', reason: 'wake', assignmentId: null, budgetRef: null }
  )
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: AVATAR_WAKE_CALLER_KEY,
    turn: {
      body,
      operationId,
      expectedRuntimeFence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      delivery: 'now'
    }
  })
  if (outcome.kind === 'refused') {
    return { ok: false, reason: outcome.refusal.code }
  }
  if (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected') {
    return { ok: false, reason: outcome.submission.reason ?? 'rejected' }
  }
  return { ok: true }
}

/**
 * Clears the chat's context with the host's own `/clear`: it stops the agent and records the
 * boundary, so the next start runs a fresh provider session. A refusal (a turn or prompt still
 * open, a command in flight) comes back as `ok: false`.
 */
export async function clearAvatarContext(
  host: AvatarSessionHost,
  sessionId: string,
  now: number
): Promise<AvatarHostTurnResult> {
  const result = await host.conversationCommand(
    { callerKey: AVATAR_RUNTIME_CALLER_KEY },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAvatarOperationId(now),
        expectedRuntimeFence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.conversationCommand',
          sessionId,
          fields: { command: 'clear' }
        })
      },
      command: 'clear'
    }
  )
  return result.ok ? { ok: true } : { ok: false, reason: result.refusal.code }
}
