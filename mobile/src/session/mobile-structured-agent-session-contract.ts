import type { AgentSessionPromptSuggestion } from '../../../src/shared/agent-session-prompt-suggestion'
import type { MobileUsageLimitContinuation } from './use-mobile-usage-limit-continuation'
import type { MobileChatRewind } from './use-mobile-chat-rewind'
import type { MobileInterruptedContinue } from './use-mobile-interrupted-continue'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import type { MobileDecisionHost } from './decisions/mobile-decision-host-context'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import type { RpcClient } from '../transport/rpc-client'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import type { MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileNativeChatSession } from './use-mobile-native-chat-session'
import type { NativeChatLiveTurnIndicator } from '../../../src/shared/native-chat-turn-status'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import type { StructuredAgentLatestWorkflow } from '../../../src/shared/structured-agent-session-latest-workflow'
import type { useMobileStructuredAgentOptions } from './use-mobile-structured-agent-options'
import type { useMobileStructuredAgentTurnTiming } from './use-mobile-structured-agent-turn-timing'
import type { StructuredMobileSendAttachment } from './use-mobile-structured-send-with-outcome'
import type {
  MobileNativeChatCommandRefusalCauses,
  MobileNativeChatSendErrorReporter
} from './use-mobile-native-chat-send-error'
import type { MobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import type {
  MobileHarnessSwitchMode,
  MobileHarnessSwitchOutcome
} from './mobile-native-chat-harness-switch'

export type StructuredMobileSession = ReturnType<typeof useMobileStructuredAgentOptions> &
  ReturnType<typeof useMobileStructuredAgentTurnTiming> & {
    session: MobileNativeChatSession
    isWorking: boolean
    turnId: string | null
    /** What labels the live turn's one indicator row. */
    turnIndicator: NativeChatLiveTurnIndicator
    usageLimitContinuation: MobileUsageLimitContinuation | null
    sendWithOutcome: (
      text: string,
      images?: string[],
      deadline?: number,
      attachments?: readonly StructuredMobileSendAttachment[],
      intent?: MobileChatFollowUpIntent
    ) => Promise<MobileNativeChatSendOutcome>
    cancel: () => void
    receipts: ReadonlyMap<string, NativeChatResolvedPrompt>
    promptSuggestion?: AgentSessionPromptSuggestion
    latestWorkflow: StructuredAgentLatestWorkflow | undefined
    /** Undefined from a host too old to say. */
    actionablePromptIds: readonly string[] | undefined
    permission: MobileChatPermission | null
    question: MobileChatQuestion | null
    respondPermission: (optionId: string) => Promise<boolean>
    respondQuestion: (answer: string) => Promise<boolean>
    cancelPrompt: (prompt?: { itemId: string; expectedRevision: number }) => Promise<boolean>
    /** The queued-draft cards and their actions, from any host that publishes them. */
    queued: MobileStructuredQueuedMessageControls
    commandRefusalCauses: MobileNativeChatCommandRefusalCauses
    /** Running child work for the strip above the composer, as desktop shows it. */
    backgroundTasks: MobileStructuredBackgroundTasks
    /** Where this chat's `::quirky-visual` lines read their HTML from; null without a client. */
    visualSource: MobileNativeChatVisualSource | null
    rewindUndoSource?: MobileNativeChatVisualSource & { epoch: string }
    rewind?: MobileChatRewind
    interruptedContinue?: MobileInterruptedContinue
    /** This phone's photos, by the row id their send is drawn under. */
    imagePreviewsByMessageId: Record<string, string[]>
    /** The owner's consult and debate calls, acting on the lead chat; null where the host serves none. */
    consultActions: MobileConsultActions | null
    /** How this chat's decision cards are answered; null until the tab's session is known. */
    decisions: MobileDecisionHost | null
    messageAgent: string | null
    pickMessageAgent: (agent: string | null) => void
    /** Moves this chat to another harness against the fence the transcript last read. */
    switchHarness: (
      agent: string,
      mode: MobileHarnessSwitchMode,
      hostName: string
    ) => Promise<MobileHarnessSwitchOutcome>
  }

export type MobileStructuredAgentSessionArgs = {
  client: RpcClient | null
  queueSettingsClient?: RpcClient
  sessionId: string | null
  /** The key the chat's host keeps its agents under, for their names and permission modes. */
  agentHostId?: string | null
  /** Host/workspace scope used to keep same provider ids isolated. */
  sourceIdentity?: string
  draftKey?: string | null
  enabled: boolean
  /** Live transport only; gates the connection-scoped hold, and whether child rows may read live. */
  connected: boolean
  /** Capability facts from the shared runtime status probe; null follows the legacy wire. */
  hostSupport: StructuredAgentSessionHostSupport | null
  /** The chat's skill catalog as the composer last read it; a send names the skill it leads with
   *  by the file listed here. A ref because the composer reads the list after this session mounts. */
  skillCatalogRef?: { readonly current: readonly AgentSessionSlashCommand[] | undefined }
  agent: string | null
  /** The avatar's thread: its refreshes keep the conversation above them and hide their seed. */
  avatarThread?: boolean
  /** The active pane's live composer; Edit copies a card's text through it. */
  appendComposerText?: (text: string) => boolean
  onSendError: MobileNativeChatSendErrorReporter
  /** Called on any accepted queued-card action; retires the route's failure banner. */
  onActionResolved?: () => void
}
