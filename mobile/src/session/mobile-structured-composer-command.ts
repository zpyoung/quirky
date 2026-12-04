import type {
  AgentSessionConversationCommand,
  AgentSessionConversationCommandResult
} from '../../../src/shared/agent-session-conversation-command'
import {
  dispatchStructuredAgentSessionComposerCommand,
  isStructuredAgentSessionComposerCommand,
  type StructuredAgentSessionComposerOptions
} from '../../../src/shared/structured-agent-session-composer'
import { structuredAgentSessionCommandHostRefusalCause } from '../../../src/shared/structured-agent-session-command-refusal-cause'
import { agentSessionWriteNoticeEnglish } from '../../../src/shared/agent-session-refusal-notice'
import {
  isDebateDraft,
  parseDebateCommand
} from '../../../src/shared/consult/consult-debate-command'
import { parsePeerMentions } from '../../../src/shared/consult/consult-peer-mention'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import { requestStructuredAgentSessionMutation } from './mobile-structured-agent-session-rpc'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'

/** What the person sees and can do, in the words the desktop uses. */
function busyCommandText(
  command: AgentSessionConversationCommand,
  busy: 'working' | 'prompt'
): string {
  const clear = command === 'clear'
  return agentSessionWriteNoticeEnglish(
    busy === 'prompt'
      ? [clear ? 'clearAfterAnswer' : 'compactAfterAnswer']
      : ['agentStillWorking', clear ? 'runClearWhenDone' : 'runCompactWhenDone']
  )
}

export async function dispatchMobileStructuredCommand(input: {
  text: string
  hasAttachments: boolean
  client: RpcClient
  sessionId: string
  fence: number
  pending: { current: boolean }
  controller: StructuredAgentSessionComposerOptions
  /** What the agent still has in flight that refuses a command now; null when nothing does. */
  busy: () => 'working' | 'prompt' | null
  /** The host holds this command as a card behind work in flight, so nothing here holds it. */
  waitsInLine: (command: AgentSessionConversationCommand) => boolean
  /** `refusedWhile`: what the phone showed the refused command waiting on. */
  onError: MobileNativeChatSendErrorReporter
  timeoutMs: number
}): Promise<MobileNativeChatSendOutcome | null> {
  if (input.pending.current) {
    return 'rejected'
  }
  if (!isStructuredAgentSessionComposerCommand(input.text, input.controller.agent)) {
    return null
  }
  if (input.hasAttachments) {
    input.onError('Remove attachments before using a chat-session command.')
    return 'rejected'
  }
  let unknown = false
  const outcome = await dispatchStructuredAgentSessionComposerCommand(input.text, {
    ...input.controller,
    runConversationCommand: async (command) => {
      const shown = input.busy()
      const waitsInLine = input.waitsInLine(command)
      const busy = waitsInLine ? null : shown
      if (busy) {
        return { accepted: false, error: busyCommandText(command, busy), refusedWhile: busy }
      }
      input.pending.current = true
      try {
        const result =
          await requestStructuredAgentSessionMutation<AgentSessionConversationCommandResult>({
            client: input.client,
            sessionId: input.sessionId,
            expectedRuntimeFence: input.fence,
            method: 'agentSession.conversationCommand',
            fingerprintMethod: 'agentSession.conversationCommand',
            fields: waitsInLine ? { command, delivery: 'queue-if-active' } : { command },
            timeoutMs: Math.max(input.timeoutMs, 195_000)
          })
        if (
          result.status === 'unknown' ||
          (result.status === 'accepted' && result.value.state === 'unknown')
        ) {
          unknown = true
          return {
            accepted: false,
            error: 'Conversation operation was not confirmed.'
          }
        }
        if (result.status !== 'accepted') {
          return { accepted: false, error: result.message }
        }
        // A refusal names its cause only when the phone showed it, as on desktop.
        const cause = structuredAgentSessionCommandHostRefusalCause(result.value)
        return {
          accepted: !result.value.error,
          error: result.value.error ?? null,
          ...(result.value.error && cause !== undefined && cause === shown
            ? { refusedWhile: cause }
            : {})
        }
      } finally {
        input.pending.current = false
      }
    }
  })
  if (outcome.error) {
    input.onError(
      outcome.error,
      outcome.refusedWhile ? { refusedWhile: outcome.refusedWhile } : undefined
    )
  }
  return unknown ? 'unknown' : outcome.accepted ? 'accepted' : 'rejected'
}

/** Where a structured send goes when the chat's host serves consults; null for an ordinary send. */
export type MobileConsultSendRoute =
  | { kind: 'debate'; debate: NonNullable<ReturnType<typeof parseDebateCommand>> }
  | { kind: 'owner-send' }
  | { kind: 'refused'; error: string }

/** A `/debate` draft starts a debate, or is refused when malformed, never sent to the lead as text;
 *  a draft that mentions a peer with `@@` goes to the owner's consult. */
export function mobileConsultSendRoute(
  text: string,
  hasAttachments: boolean
): MobileConsultSendRoute | null {
  if (isDebateDraft(text)) {
    const debate = parseDebateCommand(text)
    if (debate === null) {
      return {
        kind: 'refused',
        error: 'Use /debate @@peer [rounds] <topic>, with a topic after the peer.'
      }
    }
    return hasAttachments
      ? { kind: 'refused', error: 'Remove attachments to start a debate.' }
      : { kind: 'debate', debate }
  }
  return parsePeerMentions(text).mentions.length > 0 ? { kind: 'owner-send' } : null
}

/** Sends a consult-routed draft. Both calls return at once; the host queues them behind a busy lead,
 *  so nothing here holds them. */
export async function dispatchMobileConsultSend(input: {
  route: MobileConsultSendRoute
  text: string
  images: readonly { type: 'image-ref'; path: string }[]
  consult: Pick<MobileConsultActions, 'ownerSend' | 'debateStart'>
  onError: MobileNativeChatSendErrorReporter
}): Promise<MobileNativeChatSendOutcome> {
  const { route } = input
  if (route.kind === 'refused') {
    input.onError(route.error)
    return 'rejected'
  }
  const outcome =
    route.kind === 'debate'
      ? await input.consult.debateStart(route.debate)
      : await input.consult.ownerSend(input.text, input.images)
  if (outcome.status === 'accepted') {
    return 'accepted'
  }
  input.onError(outcome.message)
  // nothing is drawn for a consult send the host didn't confirm, so its draft comes back as a command's does
  return 'rejected'
}
