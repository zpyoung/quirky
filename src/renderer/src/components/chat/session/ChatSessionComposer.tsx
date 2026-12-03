import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../../../../shared/agent-session-brainstorm/brainstorm-capability'
import { resolveNewChatEngine } from '../../../../../shared/chat-provider'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../../../shared/native-chat-shared-skills'
import { isAgentSessionConversationCommand } from '../../../../../shared/agent-session-conversation-command'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { AgentType } from '../../../../../shared/agent-status-types'
import type { StructuredAgentSessionQueuedMessagesController } from '@/components/native-chat/use-structured-agent-session-queued-messages'
import type { NativeChatComposerNotice } from '@/components/native-chat/native-chat-composer-notice'
import type { NativeChatComposerErrorDetail } from '@/components/native-chat/native-chat-composer-error-detail'
import type { useStructuredAgentSession } from '@/components/native-chat/use-structured-agent-session'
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
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { Composer } from '../composer/Composer'
import {
  brainstormIdeaFrom,
  composerCommandsFor,
  type ComposerCommand
} from '../composer/composer-commands'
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
  leadingAgentMentions,
  sendComposerAgentMentions
} from '../composer/composer-agent-mentions'
import { createAgentMentionPingId, sendAgentMention } from '@/runtime/agent-mention-client'
import { useAgentMentionDirectory } from './use-agent-mention-directory'
import { useComposerHarnessSwitch } from '../composer/use-composer-harness-switch'
import { SwitchErrorRow } from '../turn/SwitchErrorRow'
import { SwitchConfirmDialog } from './SwitchConfirmDialog'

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
    send: () => boolean | 'queued'
  ) => boolean | 'queued'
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
      starting,
      transportEnabled,
      sendBlockedReason,
      unavailableHint,
      working,
      onStop,
      notices,
      onError,
      brainstorm
    } = props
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
    const { engineChoice, noEngine, engineUnresolved } = useChatEngineChoice({
      sessionId,
      agent,
      worktreeId
    })
    const hostAgent = useHostStructuredAgent(target, agent)
    const acceptsImages = useStructuredAgentAcceptsImages(target, agent, controller.acceptsImages)
    const planModeAvailable = hostAgent?.capabilities.planMode === true
    const runtimeEnvironmentId = target.kind === 'local' ? null : (target.environmentId ?? null)

    const hostServesBrainstorm = useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_BRAINSTORM_CAPABILITY
    )
    const hostSharesSkills = useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY
    )
    const commands = useMemo(
      () =>
        composerCommandsFor({
          conversationCommands: controller.conversationCommands,
          sessionCommands: controller.sessionCommands,
          brainstorm: hostServesBrainstorm,
          sharedSkills: hostSharesSkills
        }),
      [
        controller.conversationCommands,
        controller.sessionCommands,
        hostServesBrainstorm,
        hostSharesSkills
      ]
    )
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
    const pingAgents = async (text: string): Promise<boolean | null> => {
      const listed = await refreshMentions()
      const addressed = leadingAgentMentions(text, new Set(listed.map((entry) => entry.handle)))
      if (addressed === null) {
        return null
      }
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
      const idea =
        brainstorm && hostServesBrainstorm && attachments.length === 0
          ? brainstormIdeaFrom(text, brainstorm.awaitingIdea)
          : null
      if (brainstorm && idea !== null) {
        return starting ? false : brainstorm.start(idea)
      }
      const steer = options?.intent === 'steer'
      const skills = hostSharesSkills ? skillPicksIn(text, commands) : []
      return sendThroughLaunch(text, attachments.length > 0, () => {
        const sent =
          skills.length > 0
            ? controller.send(text, attachments, { skills })
            : controller.send(text, attachments)
        if (steer && sent === 'queued') {
          controller.queuedMessages.steerNewest()
        }
        return sent
      })
    }
    const onSubmit: ComposerSubmit = (text, attachments, options) => {
      if (noEngine) {
        onError(noEngineMessage())
        return false
      }
      if (engineUnresolved) {
        return false
      }
      if (!directory.supported || !text.trimStart().startsWith('@')) {
        return sendToChat(text, attachments, options)
      }
      if (attachments.length > 0) {
        const known = new Set(directory.agents.map((entry) => entry.handle))
        if (leadingAgentMentions(text, known) !== null) {
          onError(
            translate(
              'components.chat.composer.mentionTextOnly',
              'A ping carries text only. Remove the attachments to send it.'
            )
          )
          return false
        }
        return sendToChat(text, attachments, options)
      }
      return pingAgents(text).then((pinged) => pinged ?? sendToChat(text, attachments, options))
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
        <Composer
          ref={composerHandle}
          mode="chat"
          onSubmit={onSubmit}
          queue={queue}
          settings={settings}
          engineChoice={engineChoice}
          draftScopeKey={structuredAgentSessionDraftScopeKey(sessionId)}
          disabled={unavailableHint !== undefined || noEngine || engineUnresolved}
          acceptsImages={acceptsImages}
          commands={commands}
          onRunCommand={onRunCommand}
          planModeAvailable={planModeAvailable}
          working={working}
          canStop={controller.canStop}
          {...(onStop ? { onStop } : {})}
          queueMove={queueMove}
          workspace={workspace}
          {...(mentions ? { mentions } : {})}
          agentLabel={structuredAgentLabel(agent)}
          {...(harness && engineChoice.locked ? { harness } : {})}
        />
        {confirm ? <SwitchConfirmDialog {...confirm} /> : null}
      </>
    )
  }
)
