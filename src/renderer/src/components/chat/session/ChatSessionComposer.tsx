import { forwardRef, useContext, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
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
import { useChatEngineChoice } from '../composer/use-chat-engine-choice'
import {
  useHostStructuredAgent,
  useStructuredAgentAcceptsImages
} from '@/runtime/use-host-structured-agent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/native-chat-composer-draft-store'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapability
} from '@/runtime/structured-agent-session-host-capability'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { Composer } from '../composer/Composer'
import { useChatSessionSpokenReplies } from './use-spoken-native-chat-replies'
import { ChatReplyStrip, type ChatReplyTarget } from '../turn/ChatReply'
import { useBotComposerPermissionLabel } from './use-bot-composer-permission-label'
import type { ComposerCommand } from '../composer/composer-commands'
import { DebateSheet } from '../consult/DebateSheet'
import type { ConsultController } from '../consult/use-consult'
import type { PeerPickerSource } from '../composer/use-peer-suggestions'
import type {
  ComposerHandle,
  ComposerQueueMove,
  ComposerWorkspace
} from '../composer/composer-types'
import { useComposerHarnessSwitch } from '../composer/use-composer-harness-switch'
import { SwitchErrorRow } from '../turn/SwitchErrorRow'
import { SwitchConfirmDialog } from './SwitchConfirmDialog'
import {
  noChatEngineMessage,
  useChatComposerSubmit,
  type ChatComposerSubmitInput,
  type ChatMessageTarget
} from './use-chat-composer-submit'
import type { ChatForkActions } from './use-chat-fork'
import { ChatEngineChoiceContext } from './chat-engine-choice-context'

type Controller = ReturnType<typeof useStructuredAgentSession>

/** Why a paired chat's files can't upload yet: its host has not created the chat. */
function sessionAttachmentNotReadyNotice(
  agent: AgentType,
  starting: boolean,
  executionHostId: string
): string {
  const label = structuredAgentLabel(agent, executionHostId)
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
  sendThroughLaunch: ChatComposerSubmitInput['sendThroughLaunch']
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
  workflow?: ChatComposerSubmitInput['workflow']
  /** The avatar's chat: the engine never switches, no model or permission picker shows,
   *  and each message carries the prefix taken at send time. */
  avatar?: { takeMessagePrefix: () => string | null; peekMessagePrefix?: () => string | null }
  /** The chat's consults and debates; `@@` mentions, `/debate` and the Debate button need `served`. */
  consult?: ConsultController
  fork?: ChatForkActions
  reply?: ChatReplyTarget
  dismissReply?: (target: ChatReplyTarget) => void
  revealReply?: (itemId: string) => void
  /** Stands in the empty box, in place of the composer's own line. */
  placeholder?: string
}

type ComposerBodyProps = ChatSessionComposerProps & {
  engine: ReturnType<typeof useChatEngineChoice>
}

const ComposerBody = forwardRef<ComposerHandle, ComposerBodyProps>(
  function ChatSessionComposerBody(props, ref) {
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
      workflow,
      avatar,
      consult,
      fork,
      reply,
      dismissReply,
      revealReply,
      placeholder,
      engine
    } = props
    const executionHostId = executionHostIdForStructuredTarget(target)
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
      worktreeId,
      isVisible
    })
    const canPickMessageAgent = useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY
    )
    const [picked, setPicked] = useState<ChatMessageTarget | null>(null)
    const messageTarget = picked?.sessionId === sessionId && avatar === undefined ? picked : null
    const { engineChoice, noEngine, engineUnresolved } = engine
    const hostAgent = useHostStructuredAgent(target, agent)
    const acceptsImages = useStructuredAgentAcceptsImages(target, agent, controller.acceptsImages)
    const planModeAvailable = hostAgent?.capabilities.planMode === true
    const runtimeEnvironmentId = target.kind === 'local' ? null : (target.environmentId ?? null)
    const fixedPermissionLabel = useBotComposerPermissionLabel(worktreeId, runtimeEnvironmentId)

    const { onSubmit, commands, mentions } = useChatComposerSubmit({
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
      onMessageTargetSent: (sent) => setPicked((current) => (current === sent ? null : current)),
      trackDictated: spokenReplies.track
    })
    const consultServed = consult?.served === true
    const peerSource = useMemo<PeerPickerSource | undefined>(
      () => (consultServed ? { target, sessionId } : undefined),
      [consultServed, sessionId, target]
    )
    const [debateOpen, setDebateOpen] = useState(false)
    const settings = useMemo(
      () => ({ surface: controller.optionSurface, setOption: controller.setStructuredOption }),
      [controller.optionSurface, controller.setStructuredOption]
    )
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
                sessionPendingNotice: sessionAttachmentNotReadyNotice(
                  agent,
                  starting,
                  executionHostId
                )
              })
        }
      }),
      [
        agent,
        executionHostId,
        paneKey,
        runtimeEnvironmentId,
        sessionId,
        starting,
        tabId,
        transportEnabled,
        worktreeId
      ]
    )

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
            text: noChatEngineMessage()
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
                agent: [
                  structuredAgentLabel(messageTarget.agent, executionHostId),
                  messageTarget.options?.model
                ]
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
          {...(workflow?.hold?.cancel ? { cancelHeldCommand: workflow.hold.cancel } : {})}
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
          agentLabel={structuredAgentLabel(agent, executionHostId)}
          {...(avatar === undefined
            ? {}
            : {
                idlePlaceholder: translate(
                  'components.avatar.composer.placeholder',
                  'Message the avatar…'
                )
              })}
          {...(placeholder === undefined ? {} : { idlePlaceholder: placeholder })}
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

const ComposerWithOwnEngine = forwardRef<ComposerHandle, ChatSessionComposerProps>(
  function ChatSessionComposerWithOwnEngine(props, ref) {
    const { sessionId, agent, target, worktreeId, isVisible = true } = props
    const engine = useChatEngineChoice({ sessionId, agent, target, worktreeId, isVisible })
    return <ComposerBody {...props} engine={engine} ref={ref} />
  }
)

/**
 * The chat's composer wired to its session: sends and queue from the controller, the `/` list from
 * what the session reports, plan mode where the agent declares it, and the notices a refused send
 * or a held host leaves above the card.
 */
export const ChatSessionComposer = forwardRef<ComposerHandle, ChatSessionComposerProps>(
  function ChatSessionComposer(props, ref) {
    const shared = useContext(ChatEngineChoiceContext)
    return shared ? (
      <ComposerBody {...props} engine={shared} ref={ref} />
    ) : (
      <ComposerWithOwnEngine {...props} ref={ref} />
    )
  }
)
