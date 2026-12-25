/**
 * The chat view kit, version 1: what a plugin's chat view is built from. Quirky supplies React and
 * these hooks and pieces; everything here only gains members within a major version.
 */

import type { ComponentType, ReactNode } from 'react'
import type { VerificationChecklist } from './check-results.js'

export declare const CHAT_VIEW_KIT_MAJOR: 1

/** What a view bundle exports. A view that keeps its chat waiting for ten seconds, outside a
 *  `Suspense` of its own, loses the chat to the built-in view. */
export type PluginChatViewModule = {
  chatViewKit: 1
  ChatView: ComponentType<PluginChatViewProps>
}

export type PluginChatViewProps = {
  sessionId: string
  agent: ChatViewAgent
  isVisible: boolean
}

export type ChatViewAgent = {
  id: string
  name: string
  iconUrl?: string
  fromPlugin: boolean
}

export type ChatViewItem = {
  id: string
  /** A kind this list does not name is valid; `ChatTimelineItem` draws it as a labelled row. */
  kind:
    | 'message'
    | 'reasoning'
    | 'tool'
    | 'diff'
    | 'request'
    | 'plan'
    | 'turn'
    | 'status'
    | (string & {})
  role?: 'user' | 'assistant'
  text?: string
  turnId?: string
  at?: number
  tool?: ChatViewTool
  diff?: { path: string; patch: string; truncated: boolean }
  startedByAgent?: true
  /** On the row that lists what the chat's changes need checked; `text` says the same. */
  checklist?: VerificationChecklist
}

export type ChatViewTool = {
  callId: string
  name: string
  title?: string
  state: 'running' | 'done' | 'failed'
  input?: unknown
  output?: string
}

export type ChatViewRequest = {
  id: string
  kind: 'approval' | 'question'
  title: string
  detail?: string
  /** An approval has one question. */
  questions: {
    id: string
    prompt: string
    choices: { id: string; label: string; detail?: string }[]
    multiple: boolean
    allowsText: boolean
  }[]
}

export type ChatViewAnswer = {
  answers: { questionId: string; choiceIds: string[]; text?: string }[]
}

export type ChatViewModelOption = { id: string; label: string }

export type ChatViewOption = {
  id: string
  label: string
  value: string
  choices: { id: string; label: string }[]
}

export type ChatViewSubagent = {
  id: string
  name: string
  state: 'running' | 'idle' | 'done' | 'failed' | 'stopped' | 'unknown'
  summary?: string
  tokens?: number
  runId?: string
}

/** Holds the newest 200 messages and 524,288 characters of text, dropping the oldest first; a single longer message keeps its end. */
export type ChatViewTranscript = {
  state: 'loading' | 'live' | 'ended' | 'unsupported'
  messages: readonly { role: string; text: string }[]
  close(): void
}

export type ChatViewAgentData = {
  key: string
  format: 'text' | 'lines' | 'json'
  value: unknown
  /** The value was cut, or did not parse; `value` is then the text that is there. */
  truncated: boolean
  updatedAt: number
}

export type ChatSendResult = 'sent' | 'queued' | 'refused'

export type QueuedChatMessage = { id: string; text: string }

export type ChatHeaderProps = { title?: string; trailing?: ReactNode }

/**
 * What `ChatTimeline` draws:
 *
 * - With neither prop, the chat's turns as the built-in Chat draws them: numbers, folding, footers
 *   and the line for a turn the agent started. An item of a kind the built-in Chat doesn't know
 *   shows as a labelled row, where it falls in its turn.
 * - With `renderItem` alone, the same turns. It is asked about each item that has a row of its own;
 *   a node stands where that row did, inside its turn, `null` draws nothing there, and `undefined`
 *   keeps the default. Turn numbers, folding, counts and footers stay as they are. It is not asked
 *   about `turn` items, nor about an item that draws no row, such as one a later item replaced.
 * - With `items`, a flat list of exactly those items with no turns, and `renderItem` applies to
 *   each of them.
 *
 * Fork and rewind are offered only in the built-in Chat.
 */
export type ChatTimelineProps = {
  items?: readonly ChatViewItem[]
  /** Returning undefined draws the default for that item. */
  renderItem?: (item: ChatViewItem) => ReactNode | undefined
}

export type ChatTimelineItemProps = { item: ChatViewItem }

export type ChatComposerProps = { above?: ReactNode; placeholder?: string }

export type ChatRequestCardProps = {
  request: ChatViewRequest
  onAnswer?: (answer: ChatViewAnswer) => void
}

export type ChatSubagentListProps = {
  subagents?: readonly ChatViewSubagent[]
  onOpen?: (id: string) => void
}

export declare function useChatItems(): {
  items: readonly ChatViewItem[]
  hasOlder: boolean
  loadOlder(): Promise<void>
}

export declare function useChatTurn(): {
  state: 'idle' | 'working' | 'waiting'
  startedByAgent: boolean
  stop(): Promise<void>
}

export declare function useChatSend(): {
  send(text: string): Promise<ChatSendResult>
  queued: readonly QueuedChatMessage[]
}

export declare function useChatRequests(): {
  requests: readonly ChatViewRequest[]
  answer(id: string, answer: ChatViewAnswer): Promise<void>
}

export declare function useChatOptions(): {
  model: ChatViewModelOption | null
  options: readonly ChatViewOption[]
  setOption(id: string, value: string): Promise<void>
}

export declare function useChatSubagents(): {
  subagents: readonly ChatViewSubagent[]
  openTranscript(id: string): ChatViewTranscript
}

export declare function useAgentData(prefix?: string): readonly ChatViewAgentData[]

export declare const ChatHeader: ComponentType<ChatHeaderProps>
export declare const ChatTimeline: ComponentType<ChatTimelineProps>
export declare const ChatTimelineItem: ComponentType<ChatTimelineItemProps>
export declare const ChatComposer: ComponentType<ChatComposerProps>
export declare const ChatRequestCard: ComponentType<ChatRequestCardProps>
export declare const ChatSubagentList: ComponentType<ChatSubagentListProps>
