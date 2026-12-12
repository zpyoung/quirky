import { createContext, useContext } from 'react'
import type { AgentSessionCapabilities } from '../../../../../shared/agent-session-capabilities'
import type { AgentSessionPromptResponse } from '../../../../../shared/agent-session-question-answer'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import type { StructuredPromptItem } from '../../native-chat/use-structured-agent-session'
import type { NativeChatRewindSurface } from '../../native-chat/use-native-chat-rewind'
import type { AgentJournalDebateRoundItem } from '../../../../../shared/consult/consult-journal-items'
import type { ConsultActions, DebateDecisionDraft } from '../consult/use-consult'
import type { ChatMarkdownAssets } from '../markdown'
import type { WorkspaceImage } from '../panels/view-render/view-runtime'
import type { AgentsCardWatch } from './use-agents-cards-on-screen'
import type { ChatForkActions } from '../session/use-chat-fork'
import type { ChatReplyTarget } from './ChatReply'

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
  /** Client clock minus host clock, once a host sample arrived; absent omits a remote live
   *  run's elapsed time rather than mixing clocks. Local chats read their own clock. */
  hostClockOffsetMs?: number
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
  /** The host serves `agentSession.turnDiff` and `agentSession.fork`. */
  hostServesV1ChatMethods: boolean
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
  /** The chat's consult and debate calls; absent where its host serves none, which leaves peer
   *  cards, rounds and Open markers as history with no actions. */
  consult?: ConsultTurnEnv
}

export type ConsultTurnEnv = {
  actions: ConsultActions
  /** Opens a peer's own session in a tab beside this chat. */
  openPeerSession: (peerSessionId: string, peer: { name: string; agent: string }) => void
  /** What Save as decision prefills for a finished debate: its topic, summary and open points. */
  decisionDraftFor: (round: AgentJournalDebateRoundItem) => DebateDecisionDraft
}

export const ChatTurnEnvContext = createContext<ChatTurnEnv | null>(null)

export function useChatTurnEnv(): ChatTurnEnv {
  const env = useContext(ChatTurnEnvContext)
  if (!env) {
    throw new Error('Chat blocks render inside ChatView')
  }
  return env
}
