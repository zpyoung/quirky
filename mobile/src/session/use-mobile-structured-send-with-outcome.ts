import { selectAgentSessionCurrentRequests } from '../../../src/shared/agent-session-current-requests'
// The structured composer's one send seam: a slash command dispatches as a
// conversation command, and everything else goes out as an
// `agentSession.send` — carrying `delivery: 'queue-if-active'` only when the
// host advertises the queue and no pending prompt is one this build cannot answer.

import { useCallback } from 'react'
import { runningStructuredAgentSessionTurnId } from '../../../src/shared/structured-agent-session-live-turn'
import { pendingPromptsAllUnanswerableHere } from '../../../src/shared/agent-session-approval-subject'
import {
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment
} from '../../../src/shared/structured-agent-session-send-mutation'
import type { AgentJournalSkillRef } from '../../../src/shared/agent-session-journal-types'
import type { StructuredAgentSessionComposerOptions } from '../../../src/shared/structured-agent-session-composer'
import type { StructuredAgentSessionState } from '../../../src/shared/structured-agent-session-reducer'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import {
  dispatchMobileConsultSend,
  dispatchMobileStructuredCommand,
  mobileConsultSendRoute
} from './mobile-structured-composer-command'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import { sendMobileStructuredAgentSessionMessage } from './mobile-structured-agent-session-send'
import type { MobileStructuredSends } from './use-mobile-structured-sends'
import { structuredSessionOperationId } from './structured-session-operation-id'
import { timeoutForDeadline } from './mobile-structured-agent-session-rpc'
import { nativeChatTextWithFileReferences } from './mobile-native-chat-file-attachment'
import {
  readMobileChatQueuePreference,
  type MobileChatFollowUpIntent
} from './mobile-native-chat-follow-up-preference'
import {
  actionableStructuredApproval,
  actionableStructuredQuestion
} from './mobile-structured-actionable-prompt'
import { withoutLeadingSharedSkill } from './mobile-shared-skill-send-refs'
import type { AgentSessionInteractionMode } from '../../../src/shared/agent-session-interaction-mode'

/** Whether a send made now asks the host to queue it. The host's queue waits on any pending prompt;
 *  one this build cannot answer would hold the send forever, so it starts a turn instead. */
export function mobileStructuredSendQueues(
  queueCapable: boolean,
  state: Pick<StructuredAgentSessionState, 'items' | 'currentRequests'>
): boolean {
  return (
    queueCapable && !pendingPromptsAllUnanswerableHere(selectAgentSessionCurrentRequests(state))
  )
}

/** What rides a send: an image the agent is shown, or a file it reads from a reference the send
 *  writes after the text, as desktop sends one. */
export type StructuredMobileSendAttachment =
  | (StructuredAgentSessionAttachment & { kind?: 'image'; id?: string })
  | { kind: 'file'; id?: string; path: string }

export function useMobileStructuredSendWithOutcome(args: {
  agent: string | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  queueCapable: boolean
  queueSettingsClient?: RpcClient | null
  /** The host holds a /compact sent while the agent works as a card. */
  commandsWait: boolean
  stateRef: { readonly current: StructuredAgentSessionState }
  /** The chat reads Stopping: a send made now is drawn after the turn being stopped. */
  stopping: boolean
  accept: MobileStructuredSends['accept']
  hold: MobileStructuredSends['hold']
  commandPending: { current: boolean }
  controller: Pick<
    StructuredAgentSessionComposerOptions,
    'snapshot' | 'setOption' | 'invokeAction' | 'conversationCommands'
  >
  onSendError: MobileNativeChatSendErrorReporter
  /** The chat's own model and effort each send carries; absent for an older host, which takes neither. */
  sendOptions?: () => Readonly<Record<string, string>> | undefined
  supportsPlanSend?: boolean
  readInteractionMode?: () => AgentSessionInteractionMode | undefined
  queuedAgent?: string
  queuedAgentSupported?: boolean
  clearMessagePick?: () => void
  /** The skills the message's leading pick names; empty unless the host takes them. */
  skillRefs?: (text: string) => readonly AgentJournalSkillRef[]
  /** The chat's consult calls, where its host serves them: `@@` and `/debate` sends go there. */
  consult?: MobileConsultActions | null
  blocksSend?: () => boolean
}): (
  text: string,
  images?: string[],
  deadline?: number,
  attachments?: readonly StructuredMobileSendAttachment[],
  intent?: MobileChatFollowUpIntent
) => Promise<MobileNativeChatSendOutcome> {
  const {
    accept,
    blocksSend,
    agent,
    client,
    commandPending,
    commandsWait,
    consult,
    controller,
    enabled,
    hold,
    onSendError,
    queueCapable,
    queueSettingsClient,
    queuedAgent,
    queuedAgentSupported,
    clearMessagePick,
    sendOptions,
    supportsPlanSend,
    readInteractionMode,
    skillRefs,
    sessionId,
    stateRef,
    stopping
  } = args
  return useCallback(
    async (
      text: string,
      images?: string[],
      deadline?: number,
      attachments?: readonly StructuredMobileSendAttachment[],
      intent?: MobileChatFollowUpIntent
    ): Promise<MobileNativeChatSendOutcome> => {
      if (blocksSend?.()) {
        onSendError('Wait for the chat rewind to finish before sending.')
        return 'rejected'
      }
      const currentFence = stateRef.current.fence
      const currentEpoch = stateRef.current.epoch
      if (!client || !sessionId || !enabled || currentFence === null) {
        onSendError('Message not sent (disconnected)')
        return 'rejected'
      }
      const runningTurn = runningStructuredAgentSessionTurnId(stateRef.current)
      if (intent && (!queueSettingsClient || !queueCapable || stopping || runningTurn === null)) {
        onSendError('The running reply changed. Your draft was not sent.')
        return 'rejected'
      }
      const timeoutMs = timeoutForDeadline(deadline)
      if (timeoutMs === null) {
        onSendError('Message not sent')
        return 'rejected'
      }
      if (attachments === undefined && images !== undefined && images.length > 0) {
        onSendError('Message not sent')
        return 'rejected'
      }
      const sendAttachments = attachments ?? []
      const commandOutcome = await dispatchMobileStructuredCommand({
        text,
        hasAttachments: Boolean(sendAttachments.length || images?.length),
        client,
        sessionId,
        fence: currentFence,
        pending: commandPending,
        controller: { agent: agent ?? undefined, ...controller },
        busy: () =>
          actionableStructuredApproval(stateRef.current) ||
          actionableStructuredQuestion(stateRef.current)
            ? 'prompt'
            : runningStructuredAgentSessionTurnId(stateRef.current)
              ? 'working'
              : null,
        // A card waiting on a prompt nothing here can answer would hold it forever.
        waitsInLine: (command) =>
          command === 'compact' &&
          commandsWait &&
          !pendingPromptsAllUnanswerableHere(selectAgentSessionCurrentRequests(stateRef.current)),
        onError: onSendError,
        timeoutMs
      })
      if (commandOutcome !== null) {
        return commandOutcome
      }
      const imageAttachments: StructuredAgentSessionAttachment[] = []
      const files: { path: string }[] = []
      for (const attachment of sendAttachments) {
        if (attachment.kind === 'file') {
          files.push(attachment)
        } else {
          imageAttachments.push(attachment)
        }
      }
      const consultRoute = consult ? mobileConsultSendRoute(text, sendAttachments.length > 0) : null
      if (consult && consultRoute) {
        return dispatchMobileConsultSend({
          route: consultRoute,
          text: nativeChatTextWithFileReferences(text, files),
          images: imageAttachments.map((image) => ({
            type: 'image-ref' as const,
            path: image.path
          })),
          consult,
          onError: onSendError
        })
      }
      if (queuedAgent && !queuedAgentSupported) {
        onSendError('The host no longer supports this pick. The message was not sent.')
        clearMessagePick?.()
        return 'rejected'
      }
      const switchingAgent = Boolean(queuedAgent && queuedAgent !== agent)
      const pickedSkills = skillRefs?.(text) ?? []
      const droppedSkill = switchingAgent ? pickedSkills[0] : undefined
      const wireText = nativeChatTextWithFileReferences(
        droppedSkill ? withoutLeadingSharedSkill(text, droppedSkill) : text,
        files
      )
      const skills = switchingAgent ? [] : pickedSkills
      const body = structuredAgentSessionSendBody(wireText, imageAttachments, skills)
      if (body.blocks.length === 0) {
        if (droppedSkill) {
          onSendError('Add a message after the skill before sending on another agent.')
        }
        return 'rejected'
      }
      const queueChoice =
        queueCapable &&
        (stopping ||
          intent === 'queue' ||
          (intent !== 'steer' &&
            (!queueSettingsClient ||
              runningTurn === null ||
              (await readMobileChatQueuePreference(queueSettingsClient)))))
      const current = stateRef.current
      if (
        current.epoch !== currentEpoch ||
        current.fence !== currentFence ||
        blocksSend?.() ||
        (intent && runningStructuredAgentSessionTurnId(current) !== runningTurn)
      ) {
        onSendError('The chat changed. Your draft was not sent.')
        return 'rejected'
      }
      const queueDelivery = mobileStructuredSendQueues(queueChoice, current)
      if (intent === 'queue' && !queueDelivery) {
        onSendError('This chat cannot queue the message right now. Your draft was not sent.')
        return 'rejected'
      }
      const plan = !switchingAgent && readInteractionMode?.() === 'plan'
      const options = switchingAgent ? undefined : sendOptions?.()
      // The host records it under this id, which is what settles it.
      const send = {
        clientMessageId: structuredSessionOperationId(),
        body,
        queuedAt: Date.now(),
        ...(stopping ? { sentWhileStopping: true as const } : {})
      }
      const outcome = await sendMobileStructuredAgentSessionMessage({
        client,
        sessionId,
        expectedRuntimeFence: currentFence,
        text: wireText,
        attachments: imageAttachments,
        ...(queueDelivery ? { delivery: 'queue-if-active' as const } : {}),
        ...(queuedAgent ? { queuedAgent } : {}),
        ...(options ? { options } : {}),
        ...(plan
          ? { planSend: supportsPlanSend ? ('supported' as const) : ('unsupported' as const) }
          : {}),
        ...(skills.length > 0 ? { skills } : {}),
        deadline,
        clientMessageId: send.clientMessageId,
        onAccepted: (cursor) =>
          accept({ ...send, ...(cursor ? { recordedCursor: cursor } : {}) }, images),
        onError: onSendError
      })
      if (queuedAgent && outcome === 'accepted') {
        clearMessagePick?.()
      }
      if (outcome === 'unknown') {
        hold(send)
      }
      return outcome
    },
    [
      accept,
      blocksSend,
      agent,
      client,
      commandPending,
      commandsWait,
      consult,
      controller,
      enabled,
      hold,
      onSendError,
      queueCapable,
      queueSettingsClient,
      queuedAgent,
      queuedAgentSupported,
      clearMessagePick,
      sendOptions,
      supportsPlanSend,
      readInteractionMode,
      skillRefs,
      sessionId,
      stateRef,
      stopping
    ]
  )
}
