import { createContext, useContext } from 'react'
import type { AgentSessionCapabilities } from '../../../../shared/agent-session-capabilities'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session-question-answer'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { StructuredAgentSubagentRoster } from '../../../../shared/structured-agent-session-subagent-roster'
import type { StructuredPromptItem } from './use-structured-agent-session'
import type { NativeChatRewindSurface } from './use-native-chat-rewind'
import type { AgentJournalDebateRoundItem } from '../../../../shared/consult/consult-journal-items'
import type { ConsultActions, DebateExportDraft } from '../chat/consult/use-consult'
import type { ChatMarkdownAssets } from '../chat/markdown'
import type { WorkspaceImage } from '../chat/panels/view-render/view-runtime'
import type { ViewReplySurface } from '../../../../shared/view-spec/view-answer-phase'
import type { AgentsCardWatch } from '../chat/turn/use-agents-cards-on-screen'
import type { ChatForkActions } from '../chat/session/use-chat-fork'
import type { ChatReplyTarget } from '../chat/turn/ChatReply'
import type { ChatCapture } from '../chat/turn/use-chat-capture'

/** What the blocks of a turn need from the chat around them, supplied once by `ChatView`. */
export type ChatTurnEnv = {
  sessionId: string
  target: RuntimeClientTarget
  roster: StructuredAgentSubagentRoster
  rewind: NativeChatRewindSurface | undefined
  /** Ids of the asks the person can answer now; any other ask draws as history. */
  answerableAskIds: ReadonlySet<string>
  respond: (item: StructuredPromptItem, response: AgentSessionPromptResponse) => Promise<unknown>
  cancelAsk: (item: StructuredPromptItem) => void
  /** Stops the running turn; absent where the chat cannot stop it, which hides the footer's Stop. */
  stopTurn?: () => void
  /** The chat's agent is running, and may still change files. */
  isWorking?: boolean
  markdown: { assets: ChatMarkdownAssets | undefined; onOpenLink: (href: string) => void }
  onOpenPlan: ((version: number) => void) | undefined
  onOpenVisual: ((viewId: string) => void) | undefined
  /** Sends the composed comments; false when the chat refused them, which keeps them. */
  onSendComments: ((text: string) => boolean) | undefined
  /** The workspace that owns the chat; inline visual links and previews route through it. */
  worktreeId?: string | null
  /** The chat's workspace folder, which an inline visual's image paths resolve against. */
  workspaceRoot?: string | null
  /** Reads an inline visual's workspace image from the machine that owns the workspace. */
  readWorkspaceImage?: (relativePath: string) => Promise<WorkspaceImage>
  /** Answers the chat's decision cards; absent, they are drawn and say they take no answer. */
  viewReplies?: ViewReplySurface
  /** The host serves `agentSession.turnDiff` and `agentSession.fork`. */
  hostServesV1ChatMethods: boolean
  /** The turn with the newest Changes card, the one whose behavior is compared without asking. */
  newestChangesTurnId?: string | null
  fork?: ChatForkActions
  /** Lets an Agents card report when it is on screen, so the agent dock can step aside. */
  watchAgentsCard?: AgentsCardWatch
  /** The harness the chat is on now; a turn another harness made is rewound or forked back to it. */
  liveAgent?: string
  /** What the host registered for a harness, or null until it has listed it. */
  harnessCapabilities?: (agent: string) => AgentSessionCapabilities | null
  /** Opens the chat a fork made, on the harness that made the turn it forked from. */
  onForked?: (sessionId: string, agent: string) => void
  onReply?: ((reply: ChatReplyTarget) => void) | undefined
  /** Saves a part of this chat; absent where no plugin can take it. */
  capture?: ChatCapture | undefined
  /** Ids of user items Quirky itself sent, by their submission's origin; only these may draw as
   *  Quirky's quiet note instead of the person's bubble. Absent: every message is the person's. */
  hostSentItemIds?: ReadonlySet<string>
  /** The chat's consult and debate calls; absent where its host serves none, which leaves peer
   *  cards, rounds and Open markers as history with no actions. */
  consult?: ConsultTurnEnv
}

export type ConsultTurnEnv = {
  actions: ConsultActions
  /** Opens a peer's own session in a tab beside this chat. */
  openPeerSession: (peerSessionId: string, peer: { name: string; agent: string }) => void
  /** What A debate export prefills for a finished debate: its topic, summary and open points. */
  exportDraftFor: (round: AgentJournalDebateRoundItem) => DebateExportDraft
}

export const ChatTurnEnvContext = createContext<ChatTurnEnv | null>(null)

export function useChatTurnEnv(): ChatTurnEnv {
  const env = useContext(ChatTurnEnvContext)
  if (!env) {
    throw new Error('Chat blocks render inside ChatView')
  }
  return env
}
