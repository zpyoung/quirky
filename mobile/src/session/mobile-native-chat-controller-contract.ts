import type { NativeChatWorkDetail } from '../../../src/shared/native-chat-appearance-settings'
import type { NativeChatTaskPrompt } from '../../../src/shared/native-chat-task-roster'
import type { MobileUsageLimitContinuation } from './use-mobile-usage-limit-continuation'
import type { MobileChatRewind } from './use-mobile-chat-rewind'
import type { MobileInterruptedContinue } from './use-mobile-interrupted-continue'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import type { MobilePeerSession } from './mobile-native-chat-peer-session'
import type { StructuredMobileSendAttachment } from './use-mobile-structured-send-with-outcome'
import type { MobileSessionView } from '../storage/session-view-preferences'
import type { AgentSessionPromptSuggestion } from '../../../src/shared/agent-session-prompt-suggestion'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type {
  AskAnswerSelection,
  AskPrompt,
  parseAskFromStatus
} from '../../../src/shared/native-chat-ask'
import type { detectAgentPermission } from './mobile-native-chat-permission'
import type { parseAgentQuestion } from './mobile-native-chat-question'
import type {
  NativeChatLiveTurnIndicator,
  NativeChatSettledTurns
} from '../../../src/shared/native-chat-turn-status'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import type { MobileNativeChatCommandRefusalCauses } from './use-mobile-native-chat-send-error'
import type { MobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import type { MobileNativeChatPendingMessage } from './use-mobile-native-chat-drafts'
import type { useMobileNativeChatSession } from './use-mobile-native-chat-session'
import type { MobileNativeChatSessionOptionPickersProps } from './MobileNativeChatSessionOptionPickers'
import type { MobileChatOutboxControls } from './use-mobile-chat-outbox'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import type { MobileMarkdownChipAssets } from '../components/mobile-markdown-chip-targets'

/** A verified issue mention, by the id the host answered with. */
export type MobileNativeChatIssueChipDestination = { kind: 'issue'; id: string }
/** A verified explicit pull request mention, with the details the host answered with. */
export type MobileNativeChatPrChipDestination = {
  kind: 'pr'
  number: number
  item: GitHubWorkItemDetails
}
/** A verified unique commit mention: as written, and the full oid it resolved to. */
export type MobileNativeChatCommitChipDestination = { kind: 'commit'; rev: string; oid: string }
export type MobileNativeChatChipDestination =
  | MobileNativeChatIssueChipDestination
  | MobileNativeChatPrChipDestination
  | MobileNativeChatCommitChipDestination

/** Where each verified chip kind opens. A kind with no opener never resolves, so its
 *  mentions stay plain text instead of drawing a chip that leads nowhere. */
export type MobileNativeChatChipOpeners = {
  issue?: (destination: MobileNativeChatIssueChipDestination) => void
  pr?: (destination: MobileNativeChatPrChipDestination) => void
  commit?: (destination: MobileNativeChatCommitChipDestination) => void
}

export type MobileNativeChatController = {
  /** Whether a tab's effective view is chat (per-tab override, else the default). */
  isTabChatView: (tabId: string) => boolean
  setTabView: (tabId: string, view: MobileSessionView) => void
  toggleTabChatView: (tabId: string) => void
  showNativeChat: boolean
  showNativeChatRef: MutableRefObject<boolean>
  /** Resolved agent for the active chat tab (names the empty-state copy). */
  nativeChatAgent: string | null
  chatComposerText: string
  setChatComposerText: Dispatch<SetStateAction<string>>
  getChatComposerEditGeneration: () => number
  chatPending: MobileNativeChatPendingMessage[]
  chatImagePreviewsByMessageId: Record<string, string[]>
  nativeChatSession: ReturnType<typeof useMobileNativeChatSession>
  /** Where the composer leaves the chat's skill catalog for a send to name the skill it leads with. */
  nativeChatSkillCatalogRef: MutableRefObject<readonly AgentSessionSlashCommand[] | undefined>
  /** Structured lane: drives the per-turn status row and live tool progress. */
  nativeChatStructured: boolean
  /** Structured lane with a live client: where the transcript's visuals are read from. */
  nativeChatVisualSource: MobileNativeChatVisualSource | null
  nativeChatAttachmentSource?: MobileNativeChatVisualSource | null
  /** The same chat, where its host serves whole items; null before that host. */
  nativeChatItemSource: MobileNativeChatVisualSource | null
  nativeChatRewindUndoSource?: MobileNativeChatVisualSource & { epoch: string }
  /** Structured lane on a host that keeps the owner's last seen reply: where it is read and
   *  written, in the chat's live epoch. Absent on an older host, which draws no unread line. */
  nativeChatReadPositionSource?: MobileNativeChatVisualSource & { epoch: string }
  nativeChatRewind?: MobileChatRewind
  nativeChatInterruptedContinue?: MobileInterruptedContinue
  /** Structured lane: the owner's consult calls (null where the host serves none), and whether the
   *  chat serves another as its peer (undefined until the host says). */
  nativeChatConsult: {
    actions: MobileConsultActions | null
    peerSession: MobilePeerSession | null | undefined
  } | null
  nativeChatAgentWorking: boolean
  nativeChatUsageLimitContinuation?: MobileUsageLimitContinuation
  /** What labels the live turn's one indicator row; null off the structured lane. */
  nativeChatTurnIndicator: NativeChatLiveTurnIndicator | null
  /** Structured lane: host-recorded turn timing for the per-turn status rows. */
  nativeChatWorkingStartedAt: number | null
  nativeChatSettledTurns: NativeChatSettledTurns | null
  /** Structured lane: the journal that places each transcript row in its turn. */
  nativeChatTurnJournal: NativeChatTurnJournal | null
  nativeChatReceipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  /** Structured lane: open prompts a subagent asked, by that subagent, in queue order. */
  nativeChatTaskPrompts: readonly NativeChatTaskPrompt[]
  nativeChatActionablePromptIds: readonly string[] | undefined
  /** What a refused command's line stands on. */
  nativeChatCommandRefusalCauses: MobileNativeChatCommandRefusalCauses
  nativeChatCanStop: boolean
  nativeChatFollowUpChoices?: boolean
  nativeChatStreamingText?: string
  /** Agent mid-turn, regardless of whether chat is the visible view. */
  nativeChatStreamLive: boolean
  /** Host/workspace/tab/session scope for stateful streaming suppression. */
  nativeChatStreamScopeKey: string
  nativeChatPermission: ReturnType<typeof detectAgentPermission>
  /** Terminal prompt occurrence; a replacement resets only the card's local submission state. */
  nativeChatPromptKey: string | null
  nativeChatQuestion: ReturnType<typeof parseAgentQuestion>
  nativeChatPromptSuggestion?: AgentSessionPromptSuggestion
  /** The pending ask, already null while dismissed (dismissal lives here so it
   *  survives the chat-view subtree unmounting on a view toggle). */
  nativeChatAsk: ReturnType<typeof parseAskFromStatus>
  /** Stable key for the current ask card (keys the card component). */
  nativeChatAskKey: string | null
  /** Hide the current ask until a genuinely different question arrives. */
  dismissNativeChatAsk: () => void
  handleNativeChatAnswerAsk: (
    prompt: AskPrompt,
    selections: AskAnswerSelection[]
  ) => Promise<boolean>
  handleNativeChatCancelAsk: () => Promise<boolean>
  /** Terminal lane: fold the occurrence to a strip and free Send, writing nothing. */
  collapseNativeChatAsk: () => void
  collapseNativeChatPrompt?: () => void
  /** The collapsed terminal occurrence, shown as a strip above the composer. */
  nativeChatCollapsedPrompt: { title: string; expand: () => void } | null
  /** Brings the open prompt with this id above the composer, for a task waiting on it. Absent
   *  where the lane holds no such prompts. */
  openNativeChatPrompt?: (promptId: string) => void
  handleNativeChatCancelPrompt?: (prompt?: {
    itemId: string
    expectedRevision: number
  }) => Promise<boolean>
  handleNativeChatRespondPermission: (text: string) => Promise<boolean>
  handleNativeChatStop: () => void
  /** Host-held queued drafts shown as cards above the composer (structured lane; any host
   *  that publishes them). */
  nativeChatQueued: MobileStructuredQueuedMessageControls
  nativeChatOffline?: boolean
  nativeChatSavedAt?: number | null
  nativeChatOutbox?: MobileChatOutboxControls
  /** Running child work shown in a strip above the composer; null off the structured lane. */
  nativeChatBackgroundTasks: MobileStructuredBackgroundTasks | null
  /** How settled work runs open, from the serving host; null until it answers or when it
   *  predates the setting. */
  nativeChatWorkDetail?: NativeChatWorkDetail | null
  nativeChatFilePaths: string[]
  /** Verified prose chips for this chat's workspace, resolved and opened on the serving host;
   *  absent until a client is connected and the route supplied an opener for some kind. */
  nativeChatChipAssets?: MobileMarkdownChipAssets
  loadNativeChatFiles: (query: string) => void
  handleNativeChatQuestionAnswer: (text: string) => Promise<boolean>
  handleNativeChatSend: (text: string, images?: string[]) => Promise<boolean>
  /** Outcome-preserving send: callers that pasted terminal input beforehand
   *  (image sends) must see 'unknown' to heal a possibly-orphaned paste. Such a
   *  caller passes its own `deadline` so the paste it already spent and this text
   *  body share one budget instead of holding the composer for two, and `sentAt`,
   *  when Send was pressed, so the sent message is timed before the paste. */
  handleNativeChatSendWithOutcome: (
    text: string,
    images?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    sentAt?: number,
    intent?: MobileChatFollowUpIntent
  ) => Promise<MobileNativeChatSendOutcome>
  /** Launch-context text still parked on the agent's TUI input line, or null.
   *  Image sends read it to size their leading clear (one Ctrl+U per line). */
  readSeededLaunchDraft: () => string | null
  /** Model/session-option pickers for the composer, or null when the active
   *  agent has no session-option catalog. */
  nativeChatSessionOptions: MobileNativeChatSessionOptionPickersProps | null
  /** Whether the composer offers images: a structured chat by its options report. */
  nativeChatAcceptsImages: boolean
}
