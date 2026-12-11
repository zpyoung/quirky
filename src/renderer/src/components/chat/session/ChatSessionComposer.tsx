import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@/components/ui/button'
import { AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../../../../shared/agent-session-brainstorm/brainstorm-capability'
import { resolveNewChatEngine } from '../../../../../shared/chat-provider'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../../../shared/native-chat-shared-skills'
import { isAgentSessionConversationCommand } from '../../../../../shared/agent-session-conversation-command'
import {
  nativeChatReplyCommand,
  withNativeChatReply
} from '../../../../../shared/native-chat-reply'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { AgentType } from '../../../../../shared/agent-status-types'
import type { StructuredAgentSessionQueuedMessagesController } from '@/components/native-chat/use-structured-agent-session-queued-messages'
import type { NativeChatComposerNotice } from '@/components/native-chat/native-chat-composer-notice'
import type { NativeChatComposerErrorDetail } from '@/components/native-chat/native-chat-composer-error-detail'
import type { useStructuredAgentSession } from '@/components/native-chat/use-structured-agent-session'
import type { StructuredAgentSessionSendInput } from '@/components/native-chat/structured-agent-session-send-slot'
import { NativeChatPromptSlotNotices } from '@/components/native-chat/NativeChatComposerNotices'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'
import { switchStructuredDraftEngine } from '@/lib/structured-agent-session-draft-launch'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import {
  useHostStructuredAgent,
  useStructuredAgentAcceptsImages
} from '@/runtime/use-host-structured-agent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/native-chat-composer-draft-store'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapability
} from '@/runtime/structured-agent-session-host-capability'
import { Composer } from '../composer/Composer'
import { useChatSessionSpokenReplies } from './use-spoken-native-chat-replies'
import { ChatReplyStrip, type ChatReplyTarget } from '../turn/ChatReply'
import { consultSendRoute } from '../../../../../shared/consult/consult-send-route'
import { normalizeSavedPeers } from '../../../../../shared/consult/consult-saved-peer'
import { useBotComposerPermissionLabel } from './use-bot-composer-permission-label'
import {
  brainstormIdeaFrom,
  composerCommandsFor,
  type ComposerCommand
} from '../composer/composer-commands'
import { DebateSheet } from '../consult/DebateSheet'
import { sendConsultRoute } from '../consult/consult-route-send'
import type { ConsultController } from '../consult/use-consult'
import type { PeerPickerSource } from '../composer/use-peer-suggestions'
import type {
  ComposerEngineChoice,
  ComposerHandle,
  ComposerMentions,
  ComposerQueueMove,
  ComposerSubmit,
  ComposerWorkspace
} from '../composer/composer-types'
import { skillPicksIn } from '../composer/composer-skill-picks'
import {
  isOwnAgent,
  agentMentionMixedText,
  agentMentionRoute,
  possibleAgentMentionHandles,
  sendComposerAgentMentions,
  type AgentMentionDraft
} from '../composer/composer-agent-mentions'
import { createAgentMentionPingId, sendAgentMention } from '@/runtime/agent-mention-client'
import { useAgentMentionDirectory } from './use-agent-mention-directory'
import { openChatForComposerPing } from './open-chat-for-composer-ping'
import { useComposerHarnessSwitch } from '../composer/use-composer-harness-switch'
import { SwitchErrorRow } from '../turn/SwitchErrorRow'
import { SwitchConfirmDialog } from './SwitchConfirmDialog'
import {
  CHAT_MESSAGE_TOO_LARGE,
  structuredChatPromptFits
} from '../../../../../shared/rpc-contract/structured-agent-session-message-params'
import type { ChatForkActions } from './use-chat-fork'

type Controller = ReturnType<typeof useStructuredAgentSession>

const NO_ENGINES: readonly string[] = []

/**
 * The engine picker of a chat: open to the engines this workspace's host can run until the first
 * message, then the chat's engine shown and fixed. `noEngine` is a draft with nothing to run on.
 */
function useChatEngineChoice(args: {
  sessionId: string
  agent: AgentType
  worktreeId: string | undefined
}): { engineChoice: ComposerEngineChoice; noEngine: boolean; engineUnresolved: boolean } {
  const { sessionId, agent, worktreeId } = args
  const draft = useStructuredAgentSessionLaunchDraft(sessionId)
  const runnable = useAppStore(
    useShallow((state) =>
      draft && worktreeId ? listRunnableChatEngines(state, worktreeId) : NO_ENGINES
    )
  )
  // An inventory that has not loaded is not "no engine": the tab's own engine stands until it does.
  const inventoryKnown = useAppStore((state) =>
    draft && worktreeId ? readDetectedAgentsForWorktree(state, worktreeId) !== null : true
  )
  const settings = useAppStore((state) => state.settings)
  const listed = draft && inventoryKnown ? runnable : [agent]
  const current = listed.some((engine) => engine === agent) ? agent : null
  const replacement =
    draft && inventoryKnown && current === null && runnable.length > 0
      ? resolveNewChatEngine({ settings: settings ?? {}, available: runnable }).engine
      : null
  useEffect(() => {
    if (replacement !== null && worktreeId) {
      switchStructuredDraftEngine({ worktreeId, sessionId, engine: replacement })
    }
  }, [replacement, sessionId, worktreeId])
  const engineChoice: ComposerEngineChoice = {
    engines: listed.map((id) => ({ id, label: structuredAgentLabel(id) })),
    current,
    locked: !draft,
    onPick: (engine) => {
      if (worktreeId) {
        switchStructuredDraftEngine({ worktreeId, sessionId, engine })
      }
    }
  }
  return {
    engineChoice,
    noEngine: draft && inventoryKnown && runnable.length === 0,
    engineUnresolved: draft && current === null
  }
}

function noEngineMessage(): string {
  return translate(
    'components.chat.composer.noEngine',
    'No chat engine is installed here. Install Claude Code or Codex, or turn one on in Settings > Chat engines.'
  )
}

/** Why a paired chat's files can't upload yet: its host has not created the chat. */
function sessionAttachmentNotReadyNotice(agent: AgentType, starting: boolean): string {
  const label = structuredAgentLabel(agent)
  return starting
    ? translate(
        'components.native-chat.composer.sessionAttachmentsStarting',
        '{{agent}} chat is still opening. Wait for it to open, then attach the files again.',
        { agent: label }
      )
    : translate(
        'components.native-chat.composer.sessionAttachmentsFailed',
        '{{agent}} chat could not open. Use Retry in the chat, then attach the files again.',
        { agent: label }
      )
}

export type ChatSessionComposerProps = {
  controller: Controller
  sessionId: string
  agent: AgentType
  target: RuntimeClientTarget
  /** The pane is on screen; only then does the composer keep the host's agent health stream open. */
  isVisible?: boolean
  tabId: string
  paneKey: string
  /** The workspace the tab belongs to, which `@` file search reads. */
  worktreeId: string | undefined
  /** The queue as shown: the controller's, with steering held while the host may take no turn. */
  queue: StructuredAgentSessionQueuedMessagesController
  /** Sends now, restarts a failed start with the message, or refuses while the chat starts. */
  sendThroughLaunch: (
    text: string,
    withImages: boolean,
    send: () => boolean | 'queued',
    onAdmitted?: StructuredAgentSessionSendInput['onAdmitted']
  ) => boolean | 'queued'
  spokenRepliesInForeground?: boolean
  starting: boolean
  transportEnabled: boolean
  /** Present while this chat's host may not take a turn; a send is refused with its notice. */
  sendBlockedReason: string | null
  /** Present while the chat's program must be installed first; the composer is disabled. */
  unavailableHint: string | undefined
  /** Whether Stop is offered and what it does; absent while nothing can be stopped. */
  working: boolean
  onStop: (() => void) | undefined
  notices: readonly NativeChatComposerNotice[]
  onError: (message: string | null, detail?: NativeChatComposerErrorDetail) => void
  /** Starts a brainstorm from an idea. `awaitingIdea` is a New brainstorm chat whose first message
   *  is that idea. */
  brainstorm?: { awaitingIdea: boolean; start: (idea: string) => Promise<boolean> }
  /** The avatar's chat: a send never steers the running turn, the engine never switches, no model
   *  or permission picker shows, and each message carries the prefix taken at send time. */
  avatar?: { takeMessagePrefix: () => string | null }
  /** The chat's consults and debates; `@@` mentions, `/debate` and the Debate button need `served`. */
  consult?: ConsultController
  fork?: ChatForkActions
  reply?: ChatReplyTarget
  dismissReply?: (target: ChatReplyTarget) => void
  revealReply?: (itemId: string) => void
}

/**
 * The chat's composer wired to its session: sends and queue from the controller, the `/` list from
 * what the session reports, plan mode where the agent declares it, and the notices a refused send
 * or a held host leaves above the card.
 */
export const ChatSessionComposer = forwardRef<ComposerHandle, ChatSessionComposerProps>(
  function ChatSessionComposer(props, ref) {
    const {
      controller,
      sessionId,
      agent,
      target,
      isVisible = true,
      tabId,
      paneKey,
      worktreeId,
      queue,
      sendThroughLaunch,
      spokenRepliesInForeground,
      starting,
      transportEnabled,
      sendBlockedReason,
      unavailableHint,
      working,
      onStop,
      notices,
      onError,
      brainstorm,
      avatar,
      consult,
      fork,
      reply,
      dismissReply,
      revealReply
    } = props
    const spokenReplies = useChatSessionSpokenReplies({
      enabled: spokenRepliesInForeground === true && !avatar && !controller.stopPressed,
      scope: structuredAgentSessionHostKey(target),
      items: controller.journalItems,
      submissions: controller.submissions
    })
    const composerHandle = useRef<ComposerHandle>(null)
    useImperativeHandle(
      ref,
      () => ({
        focus: () => composerHandle.current?.focus(),
        openHarnessPicker: () => composerHandle.current?.openHarnessPicker?.()
      }),
      []
    )
    const { harness, confirm, failure } = useComposerHarnessSwitch({
      controller,
      sessionId,
      agent,
      target,
      isVisible
    })
    const canPickMessageAgent = useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY
    )
    const [picked, setPicked] = useState<{
      sessionId: string
      agent: string
      options?: Record<string, string>
    } | null>(null)
    const messageTarget = picked?.sessionId === sessionId && avatar === undefined ? picked : null
    const { engineChoice, noEngine, engineUnresolved } = useChatEngineChoice({
      sessionId,
      agent,
      worktreeId
    })
    const hostAgent = useHostStructuredAgent(target, agent)
    const acceptsImages = useStructuredAgentAcceptsImages(target, agent, controller.acceptsImages)
    const planModeAvailable = hostAgent?.capabilities.planMode === true
    const runtimeEnvironmentId = target.kind === 'local' ? null : (target.environmentId ?? null)
    const fixedPermissionLabel = useBotComposerPermissionLabel(worktreeId, runtimeEnvironmentId)

    const hostServesBrainstorm = useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_BRAINSTORM_CAPABILITY
    )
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
          brainstorm: hostServesBrainstorm,
          sharedSkills: hostSharesSkills,
          consult: consultServed
        }),
      [
        consultServed,
        controller.conversationCommands,
        controller.sessionCommands,
        hostServesBrainstorm,
        hostSharesSkills
      ]
    )
    const peerSource = useMemo<PeerPickerSource | undefined>(
      () => (consultServed ? { target, sessionId } : undefined),
      [consultServed, sessionId, target]
    )
    const [debateOpen, setDebateOpen] = useState(false)
    const settings = useMemo(
      () => ({ surface: controller.optionSurface, setOption: controller.setStructuredOption }),
      [controller.optionSurface, controller.setStructuredOption]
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
        ...(!transportEnabled
          ? {
              openOrigin: () =>
                openChatForComposerPing({
                  sessionId,
                  target,
                  worktreeId,
                  draft: !engineChoice.locked
                })
            }
          : {}),
        createPingId: createAgentMentionPingId,
        send: (request) => sendAgentMention(target, request)
      })
      onError(outcome.ok ? null : outcome.message)
      return outcome.ok
    }

    const queueMove = useMemo<ComposerQueueMove>(
      () => ({ target, sessionId, fence: controller.fence }),
      [controller.fence, sessionId, target]
    )
    const workspace = useMemo<ComposerWorkspace>(
      () => ({
        paneKey,
        terminalTabId: tabId,
        agent,
        ...(worktreeId === undefined ? {} : { worktreeId }),
        targetPtyId: null,
        structuredSession: {
          sessionId,
          runtimeEnvironmentId,
          ...(transportEnabled
            ? {}
            : {
                sessionPending: true,
                sessionPendingNotice: sessionAttachmentNotReadyNotice(agent, starting)
              })
        }
      }),
      [
        agent,
        paneKey,
        runtimeEnvironmentId,
        sessionId,
        starting,
        tabId,
        transportEnabled,
        worktreeId
      ]
    )

    const sendToChat: ComposerSubmit = (text, attachments, options) => {
      if (sendBlockedReason !== null) {
        onError(sendBlockedReason)
        return false
      }
      onError(null)
      const onAdmitted = options?.dictated ? spokenReplies.track : undefined
      const idea =
        brainstorm && hostServesBrainstorm && attachments.length === 0
          ? brainstormIdeaFrom(text, brainstorm.awaitingIdea)
          : null
      if (brainstorm && idea !== null) {
        return brainstorm.start(idea)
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
      if (messageTarget) {
        if (!canPickMessageAgent) {
          onError(
            translate(
              'components.chat.composer.harnessPickUpdate',
              'Update the host to pick an agent for the next message.'
            )
          )
          return false
        }
        // The launch fallback cannot carry a per-message agent.
        return (
          transportEnabled &&
          controller.send(text, attachments, {
            queuedAgent: messageTarget.agent,
            ...(messageTarget.options ? { options: messageTarget.options } : {}),
            ...(onAdmitted ? { onAdmitted } : {}),
            onSettled: (outcome) => {
              if (outcome === 'recorded') {
                setPicked((current) => (current === messageTarget ? null : current))
              }
            }
          })
        )
      }
      const steer = avatar === undefined && working && options?.intent === 'steer'
      const skills = hostSharesSkills ? skillPicksIn(text, commands) : []
      const command = reply ? nativeChatReplyCommand(text) : undefined
      const quoted =
        reply && (command === undefined || !commands.some((entry) => entry.name === command))
          ? reply
          : null
      const message = quoted ? withNativeChatReply(text, quoted) : text
      const prefix = avatar?.takeMessagePrefix() ?? null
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
      const result = sendThroughLaunch(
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
      if (quoted && result !== false) {
        dismissReply?.(quoted)
      }
      return result
    }
    const onSubmit: ComposerSubmit = (text, attachments, options) => {
      if (noEngine) {
        onError(noEngineMessage())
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
    const onRunCommand = (command: ComposerCommand): void => {
      if (!isAgentSessionConversationCommand(command.name)) {
        return
      }
      void controller.runConversationCommand(command.name).then((outcome) => {
        onError(
          outcome.error,
          outcome.refusedWhile === undefined ? undefined : { refusedWhile: outcome.refusedWhile }
        )
      })
    }

    const allNotices = noEngine
      ? [
          {
            key: 'no-engine',
            kind: 'host' as const,
            tone: 'warning' as const,
            text: noEngineMessage()
          },
          ...notices
        ]
      : notices

    return (
      <>
        <NativeChatPromptSlotNotices notices={allNotices} />
        {failure ? (
          <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 sm:px-4">
            <SwitchErrorRow
              text={failure.text}
              onPickAnother={() => composerHandle.current?.openHarnessPicker?.()}
              onOpenAccounts={failure.openAccounts}
              onDismiss={failure.dismiss}
            />
          </div>
        ) : null}
        {messageTarget ? (
          <div className="mx-auto flex w-full max-w-(--chat-content-max-width) items-center justify-between gap-2 px-3 text-xs text-chat-foreground-faint sm:px-4">
            <span>
              {translate('components.chat.composer.harnessNextMessage', 'Next message: {{agent}}', {
                agent: [structuredAgentLabel(messageTarget.agent), messageTarget.options?.model]
                  .filter(Boolean)
                  .join(' · ')
              })}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={() => setPicked(null)}>
              {translate('components.chat.composer.harnessClearMessage', 'Clear pick')}
            </Button>
          </div>
        ) : null}
        {reply && revealReply && dismissReply ? (
          <ChatReplyStrip
            target={reply}
            onReveal={revealReply}
            onDismiss={() => {
              dismissReply(reply)
              composerHandle.current?.focus()
            }}
          />
        ) : null}
        {spokenReplies.speaking ? (
          <div className="mx-auto flex w-full max-w-(--chat-content-max-width) justify-end px-3 sm:px-4">
            <Button type="button" variant="ghost" size="xs" onClick={spokenReplies.cancel}>
              {translate('components.chat.spokenReplies.stop', 'Stop speaking')}
            </Button>
          </div>
        ) : null}
        <Composer
          {...(reply && dismissReply ? { onDismissReply: () => dismissReply(reply) } : {})}
          ref={composerHandle}
          mode="chat"
          onSubmit={onSubmit}
          queue={queue}
          {...(avatar === undefined ? { settings } : {})}
          {...(fixedPermissionLabel === undefined ? {} : { fixedPermissionLabel })}
          engineChoice={engineChoice}
          draftScopeKey={structuredAgentSessionDraftScopeKey(sessionId)}
          disabled={unavailableHint !== undefined || noEngine || engineUnresolved}
          acceptsImages={acceptsImages}
          commands={commands}
          onRunCommand={onRunCommand}
          {...(fork ? { fork } : {})}
          planModeAvailable={planModeAvailable}
          working={working}
          canStop={controller.canStop}
          {...(onStop ? { onStop } : {})}
          queueMove={queueMove}
          workspace={workspace}
          {...(mentions ? { mentions } : {})}
          agentLabel={structuredAgentLabel(agent)}
          {...(avatar === undefined
            ? {}
            : {
                idlePlaceholder: translate(
                  'components.avatar.composer.placeholder',
                  'Message the avatar…'
                )
              })}
          {...(harness && engineChoice.locked && avatar === undefined
            ? {
                harness:
                  canPickMessageAgent && transportEnabled
                    ? {
                        ...harness,
                        pickForMessage: (agent, options) =>
                          setPicked({ sessionId, agent, ...(options ? { options } : {}) })
                      }
                    : harness
              }
            : {})}
          {...(peerSource
            ? { peers: peerSource, debate: { open: () => setDebateOpen(true) } }
            : {})}
        />
        {consult && peerSource ? (
          <DebateSheet
            open={debateOpen}
            onOpenChange={setDebateOpen}
            source={peerSource}
            consult={consult}
          />
        ) : null}
        {confirm ? <SwitchConfirmDialog {...confirm} /> : null}
      </>
    )
  }
)
