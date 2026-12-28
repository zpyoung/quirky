import { useMemo, useRef } from 'react'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../../../shared/native-chat-shared-skills'
import {
  nativeChatReplyCommand,
  withNativeChatReply
} from '../../../../../shared/native-chat-reply'
import { consultSendRoute } from '../../../../../shared/consult/consult-send-route'
import { normalizeSavedPeers } from '../../../../../shared/consult/consult-saved-peer'
import {
  CHAT_MESSAGE_TOO_LARGE,
  structuredChatPromptFits
} from '../../../../../shared/rpc-contract/structured-agent-session-message-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { useStructuredAgentSession } from '@/components/native-chat/use-structured-agent-session'
import type { StructuredAgentSessionSendInput } from '@/components/native-chat/structured-agent-session-send-slot'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { createAgentMentionPingId, sendAgentMention } from '@/runtime/agent-mention-client'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  agentMentionMixedText,
  agentMentionRoute,
  isOwnAgent,
  possibleAgentMentionHandles,
  sendComposerAgentMentions,
  type AgentMentionDraft
} from '../composer/composer-agent-mentions'
import {
  composerCommandsFor,
  workflowRequest,
  type ComposerCommand
} from '../composer/composer-commands'
import { skillPicksIn } from '../composer/composer-skill-picks'
import type { ComposerMentions, ComposerSubmit } from '../composer/composer-types'
import { sendConsultRoute } from '../consult/consult-route-send'
import type { ConsultController } from '../consult/use-consult'
import type { ChatReplyTarget } from '../turn/ChatReply'
import {
  useHeldWorkflowCommands,
  type WorkflowCommandHold
} from '../workflows/use-workflow-command-hold'
import { useAgentMentionDirectory } from './use-agent-mention-directory'

type Controller = ReturnType<typeof useStructuredAgentSession>

export type ChatMessageTarget = {
  sessionId: string
  agent: string
  options?: Record<string, string>
}

export function noChatEngineMessage(): string {
  return translate(
    'components.chat.composer.noEngine',
    'No chat engine is installed here. Install Claude Code or Codex, or turn one on in Settings > Chat engines.'
  )
}

export type ChatComposerSubmitInput = {
  controller: Pick<Controller, 'send' | 'conversationCommands' | 'sessionCommands'>
  sessionId: string
  target: RuntimeClientTarget
  noEngine: boolean
  engineUnresolved: boolean
  /** Present while this chat's host may not take a turn; a send is refused with it. */
  sendBlockedReason: string | null
  sendThroughLaunch: (
    text: string,
    withImages: boolean,
    send: () => boolean | 'queued',
    onAdmitted?: StructuredAgentSessionSendInput['onAdmitted']
  ) => boolean | 'queued'
  transportEnabled: boolean
  working: boolean
  onError: (message: string | null) => void
  workflow?: {
    /** Whether the chat's host has workflows at all; asked once for the chat. */
    served: boolean
    pendingCommand?: string
    commands: { title: string; slashCommand: string }[]
    hold?: WorkflowCommandHold
    start: (idea: string) => Promise<boolean>
  }
  consult?: ConsultController
  avatar?: { takeMessagePrefix: () => string | null; peekMessagePrefix?: () => string | null }
  reply?: ChatReplyTarget
  dismissReply?: (target: ChatReplyTarget) => void
  /** The harness picked for the next message alone, and what clears the pick once recorded. */
  messageTarget?: ChatMessageTarget | null
  canPickMessageAgent?: boolean
  onMessageTargetSent?: (sent: ChatMessageTarget) => void
  /** Follows a dictated send, whose reply is read aloud. */
  trackDictated?: StructuredAgentSessionSendInput['onAdmitted']
}

/**
 * The one path a chat's message takes from a view to its host: what the composer's Send does, with
 * its checks, routes and `/` list.
 */
export function useChatComposerSubmit(input: ChatComposerSubmitInput): {
  onSubmit: ComposerSubmit
  commands: readonly ComposerCommand[]
  mentions: ComposerMentions | undefined
} {
  const {
    controller,
    sessionId,
    target,
    noEngine,
    engineUnresolved,
    sendBlockedReason,
    sendThroughLaunch,
    transportEnabled,
    working,
    onError,
    workflow,
    consult,
    avatar,
    reply,
    dismissReply,
    messageTarget,
    canPickMessageAgent,
    onMessageTargetSent,
    trackDictated
  } = input
  const hostSharesSkills = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY
  )
  const consultServed = consult?.served === true
  const commands = useMemo(
    () =>
      composerCommandsFor({
        conversationCommands: controller.conversationCommands,
        sessionCommands: controller.sessionCommands,
        workflows: workflow?.commands,
        sharedSkills: hostSharesSkills,
        consult: consultServed
      }),
    [
      consultServed,
      controller.conversationCommands,
      controller.sessionCommands,
      workflow?.commands,
      hostSharesSkills
    ]
  )
  const directory = useAgentMentionDirectory(target, sessionId)
  const mentionPingIds = useRef(new Map<string, string>())
  const { refresh: refreshMentions } = directory
  const mentions = useMemo<ComposerMentions | undefined>(
    () =>
      directory.supported
        ? {
            agents: directory.agents.filter((entry) => !isOwnAgent(entry, sessionId)),
            refresh: () => void refreshMentions()
          }
        : undefined,
    [directory.agents, directory.supported, refreshMentions, sessionId]
  )
  const savedPeers = useAppStore((state) => state.settings?.consultPeers)
  const savedPeerNames = useMemo(
    () => new Set(normalizeSavedPeers(savedPeers).map((peer) => peer.name)),
    [savedPeers]
  )
  const pingAgents = async (addressed: AgentMentionDraft): Promise<boolean> => {
    const outcome = await sendComposerAgentMentions({
      mentions: addressed,
      fromSessionId: sessionId,
      pingIds: mentionPingIds.current,
      createPingId: createAgentMentionPingId,
      send: (request) => sendAgentMention(target, request)
    })
    onError(outcome.ok ? null : outcome.message)
    return outcome.ok
  }

  const routeToChat = (
    late: boolean,
    ...[text, attachments, options]: Parameters<ComposerSubmit>
  ): ReturnType<ComposerSubmit> => {
    if (sendBlockedReason !== null) {
      onError(sendBlockedReason)
      return false
    }
    onError(null)
    const onAdmitted = options?.dictated ? trackDictated : undefined
    const idea =
      workflow?.served && attachments.length === 0
        ? workflowRequest(text, workflow.commands, workflow.pendingCommand)
        : null
    if (workflow && idea !== null) {
      if (late) {
        onError(
          translate(
            'components.chat.composer.commandNotReady',
            'The chat is still loading. Send the command again in a moment.'
          )
        )
        return false
      }
      return workflow.start(idea)
    }
    const route = consult?.served ? consultSendRoute(text, attachments.length > 0) : null
    if (consult && route) {
      return sendConsultRoute({
        route,
        text,
        images: attachments.map((attachment) => ({
          type: 'image-ref' as const,
          path: attachment.path
        })),
        actions: consult.actions,
        onError
      })
    }
    if (messageTarget && !canPickMessageAgent) {
      onError(
        translate(
          'components.chat.composer.harnessPickUpdate',
          'Update the host to pick an agent for the next message.'
        )
      )
      return false
    }
    const steer = working && options?.intent === 'steer'
    const skills = hostSharesSkills ? skillPicksIn(text, commands) : []
    const command = reply ? nativeChatReplyCommand(text) : undefined
    const quoted =
      reply && (command === undefined || !commands.some((entry) => entry.name === command))
        ? reply
        : null
    const message = quoted ? withNativeChatReply(text, quoted) : text
    const prefix = avatar
      ? avatar.peekMessagePrefix
        ? avatar.peekMessagePrefix()
        : avatar.takeMessagePrefix()
      : null
    const outgoing = prefix === null ? message : `${prefix}\n${message}`
    if (
      !structuredChatPromptFits([
        ...(outgoing.trim() ? [{ type: 'text', text: outgoing.trimEnd() }] : []),
        ...attachments.map(({ path }) => ({ type: 'image-ref', path }))
      ])
    ) {
      onError(CHAT_MESSAGE_TOO_LARGE)
      return false
    }
    // The launch fallback cannot carry a per-message agent.
    const result = messageTarget
      ? transportEnabled &&
        controller.send(outgoing, attachments, {
          queuedAgent: messageTarget.agent,
          ...(messageTarget.options ? { options: messageTarget.options } : {}),
          ...(onAdmitted ? { onAdmitted } : {}),
          onSettled: (outcome) => {
            if (outcome === 'recorded') {
              onMessageTargetSent?.(messageTarget)
            }
          }
        })
      : sendThroughLaunch(
          outgoing,
          attachments.length > 0,
          () =>
            steer || skills.length > 0 || onAdmitted
              ? controller.send(outgoing, attachments, {
                  ...(steer ? { steer: true } : {}),
                  ...(skills.length ? { skills } : {}),
                  ...(onAdmitted ? { onAdmitted } : {})
                })
              : controller.send(outgoing, attachments),
          onAdmitted
        )
    if (result !== false && avatar?.peekMessagePrefix) {
      avatar.takeMessagePrefix()
    }
    if (quoted && result !== false) {
      dismissReply?.(quoted)
    }
    return result
  }
  const sendNow: ComposerSubmit = (...message) => routeToChat(false, ...message)
  const sendOrHold = useHeldWorkflowCommands(workflow?.hold, sendNow, (...message) =>
    routeToChat(true, ...message)
  )
  const sendToChat = sendBlockedReason === null ? sendOrHold : sendNow
  const onSubmit: ComposerSubmit = (text, attachments, options) => {
    if (noEngine) {
      onError(noChatEngineMessage())
      return false
    }
    if (engineUnresolved) {
      return false
    }
    if (!directory.supported || possibleAgentMentionHandles(text, savedPeerNames).length === 0) {
      return sendToChat(text, attachments, options)
    }
    return refreshMentions().then((listed) => {
      const route = agentMentionRoute(
        text,
        new Set(listed.map((entry) => entry.handle)),
        savedPeerNames
      )
      if (route === null) {
        return sendToChat(text, attachments, options)
      }
      if (route.kind === 'mixed') {
        onError(agentMentionMixedText())
        return false
      }
      if (attachments.length > 0) {
        onError(
          translate(
            'components.chat.composer.mentionTextOnly',
            'A ping carries text only. Remove the attachments to send it.'
          )
        )
        return false
      }
      return pingAgents(route.mentions)
    })
  }
  return { onSubmit, commands, mentions }
}
