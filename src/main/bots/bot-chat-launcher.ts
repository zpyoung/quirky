// How bot chats start, take host turns and read back replies: Claude chats through the terminal
// launch path, Mercury chats through the structured create, both in the bot's home.

import { randomUUID } from 'node:crypto'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-chat-permission-mode'
import { agentSessionLeaseIsReleased } from '../../shared/agent-session-lease-adjudication'
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session-queued-submission'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { launchHostChat, launchStructuredHostChat } from '../agent-launch/host-chat-launch'
import { mintAvatarOperationId } from '../avatar/avatar-host-turns'
import { mercuryAdmissionFor } from '../mercury-supervisor/mercury-supervisor-receipts'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import type { Store } from '../persistence'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { ensureBotHome, type BotHome, type BotSoulMarker } from './bot-home'
import type { BotChatLauncher } from './bot-runtime'
import { botReceiptFromEvidence } from './bot-delivery-receipts'
import { BotLaunchNotStartedError } from './bot-delivery-attempt'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'

const BOT_WAKE_CALLER_KEY = 'bot-wake'

function warn(message: string, fields?: Record<string, unknown>): void {
  console.warn(`[bots] ${message}`, fields ?? {})
}

export async function installedHost(runtime: QuirkyRuntimeService) {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('The agent session host is not installed.')
  }
  return host
}

function textOfMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  if (Reflect.get(body, 'kind') !== 'message' || Reflect.get(body, 'role') !== 'assistant') {
    return null
  }
  const blocks = Reflect.get(body, 'blocks')
  if (!Array.isArray(blocks)) {
    return null
  }
  const text = blocks
    .flatMap((block: unknown) =>
      typeof block === 'object' &&
      block !== null &&
      Reflect.get(block, 'type') === 'text' &&
      typeof Reflect.get(block, 'text') === 'string'
        ? [String(Reflect.get(block, 'text'))]
        : []
    )
    .join('\n')
  return text.length > 0 ? text : null
}

/** Whether a bot chat has a viewer, a live or queued turn, or a prompt waiting on you: the same
 *  facts `retireIdle` refuses on, read without closing anything. */
export async function botChatBusy(
  runtime: QuirkyRuntimeService,
  sessionId: string
): Promise<boolean> {
  const host = await installedHost(runtime)
  const record = host.deps.store.getRecord(sessionId)
  if (record === null) {
    return false
  }
  const work = host.currentWork(sessionId)
  if (
    !agentSessionLeaseIsReleased(record.lease) ||
    work?.working() === true ||
    work?.hasActionablePrompt() === true
  ) {
    return true
  }
  const journal = await host.conversationJournal(sessionId)
  return journal.submissions().some(isQueuedAgentJournalSubmission)
}

export function createBotChatLauncher(
  runtime: QuirkyRuntimeService,
  store: Store,
  soulMarker: BotSoulMarker
): BotChatLauncher {
  const send: BotChatLauncher['send'] = async (sessionId, text, beforeRun, operationId, origin) => {
    const host = await installedHost(runtime)
    const sentAs = operationId ?? mintAvatarOperationId(Date.now())
    const body = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text }]
    }
    if (origin) {
      mercuryDispatchOrigins.mark({ sessionId, messageId: sentAs, body }, origin)
    }
    const outcome = await sendAgentTurn({
      kind: 'structured-session',
      host,
      sessionId,
      callerKey: BOT_WAKE_CALLER_KEY,
      turn: {
        body,
        operationId: sentAs,
        expectedRuntimeFence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
        delivery: beforeRun ? 'now' : 'queue',
        ...(beforeRun ? { beforeRun } : {})
      }
    })
    return (
      outcome.kind !== 'refused' &&
      !(outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected')
    )
  }
  const launchClaudeBotChat = (args: {
    home: BotHome
    sessionId: string
    prompt: string
    model: string | null
    beforePrompt: (() => void) | undefined
  }) =>
    launchHostChat(runtime, {
      agent: 'claude',
      workspaceKey: args.home.workspaceKey,
      // The review seed must pass the same durable admission check as any review wake.
      prompt: args.beforePrompt ? '' : args.prompt,
      sessionId: args.sessionId,
      sessionOptions: {
        [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask',
        ...(args.model ? { model: args.model } : {})
      },
      role: 'bot'
    })
  return {
    ensureHome: (bot) =>
      ensureBotHome(runtime, store.getProfileStorageDirectory(), bot, soulMarker),
    mintSessionId: (agent = 'claude') => createStructuredAgentSessionId(agent, randomUUID),
    launch: async (args) => {
      const { home, sessionId, prompt, model, title, beforePrompt, agent = 'claude' } = args
      let launched: { tabId: string | null }
      try {
        launched =
          agent === 'claude'
            ? await launchClaudeBotChat({ home, sessionId, prompt, model, beforePrompt })
            : await launchStructuredHostChat(runtime, {
                agent,
                workspaceKey: home.workspaceKey,
                sessionId,
                // the seed goes below under the delivery's own operation id, so a lost answer is
                // settled by its receipt; a review seed also passes its fence there
                prompt: ''
              })
      } catch (error) {
        // checked right after our own call failed, so no later create can still land
        throw getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) == null
          ? new BotLaunchNotStartedError(error)
          : error
      }
      if (agent !== 'claude' || beforePrompt) {
        const seeded = await send(sessionId, prompt, beforePrompt, args.operationId, args.origin)
        if (!seeded) {
          throw new Error(
            beforePrompt
              ? 'The review prompt was not admitted.'
              : 'The first message was not admitted.'
          )
        }
      }
      try {
        await getStructuredAgentSessionHost()?.deps.store.setConversationName(sessionId, title)
      } catch (error) {
        warn('could not name a bot chat', { sessionId, error: String(error) })
      }
      return launched
    },
    send,
    receipt: async (sessionId, clientMessageId, receiver) => {
      const host = await installedHost(runtime)
      const hostRecord = host.deps.store.getRecord(sessionId) !== null
      const submissions = hostRecord
        ? (await host.conversationJournal(sessionId)).submissions()
        : []
      const submission =
        clientMessageId === null
          ? submissions[0]
          : submissions.find((entry) => entry.clientMessageId === clientMessageId)
      // Mercury is asked by the stable id the attempt went out under, whatever the host still holds
      const asked = clientMessageId ?? submission?.clientMessageId ?? null
      return botReceiptFromEvidence({
        receiver,
        hostRecord,
        submission,
        mercury:
          receiver === 'mercury' && asked !== null
            ? await mercuryAdmissionFor(sessionId, asked)
            : undefined
      })
    },
    close: async (sessionId) => {
      await (await installedHost(runtime)).close(sessionId, 'evict')
    },
    retireIdle: async (sessionId, retire) => {
      const host = await installedHost(runtime)
      const record = host.deps.store.getRecord(sessionId)
      if (record !== null && !agentSessionLeaseIsReleased(record.lease)) {
        return
      }
      const journal = record === null ? null : await host.conversationJournal(sessionId)
      let refused = false
      try {
        await host.close(sessionId, 'evict', () => {
          const current = host.deps.store.getRecord(sessionId)
          const work = host.currentWork(sessionId)
          refused =
            (current !== null &&
              (record === null || !agentSessionLeaseIsReleased(current.lease))) ||
            work?.working() === true ||
            work?.hasActionablePrompt() === true ||
            journal?.submissions().some(isQueuedAgentJournalSubmission) === true ||
            !retire()
          return !refused
        })
      } catch (error) {
        if (!refused) {
          throw error
        }
      }
    },
    lastReply: async (sessionId) => {
      const host = await installedHost(runtime)
      const { page } = await host.history({ sessionId, direction: 'tail', limit: 40 }, 'own-agent')
      for (const item of page.items.toReversed()) {
        const text = textOfMessage(item.body)
        if (text !== null) {
          return text
        }
      }
      return null
    }
  }
}
