import type { ComponentType, ReactNode } from 'react'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AvatarFeed } from '../avatar/blocks/avatar-block-feed'

export const CHAT_VIEW_CONTRACT_VERSION = 1

export type ChatViewSurface = 'tab' | 'avatar'

export type AvatarChatMount = {
  header: ReactNode
  aboveComposer?: ReactNode
  emptyState?: ReactNode
  /** Prepended to each message as it is sent; null sends the text alone. */
  takeMessagePrefix: () => string | null
  /** When supplied, the prefix is consumed only after a send is accepted. */
  peekMessagePrefix?: () => string | null
  /** Stopped history must never mount a live controller or an older release's action paths. */
  readOnly?: boolean
  /** Each new value focuses the composer. */
  focusRequest: number
  /** The avatar's state, rules and log, which draw Quirky's own rows and claim chips in the chat. */
  feed?: AvatarFeed
}

export type ChatViewProps = {
  tabId: string
  groupId?: string
  sessionId: string
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  isFocusedGroup: boolean
  /** Each new value focuses the composer, tabs included. */
  focusRequest?: number
  avatar?: AvatarChatMount
}

export type ChatViewModule = { contract: 1; ChatView: ComponentType<ChatViewProps> }

export type ChatHostModuleRegistry = {
  contract: 1
  /** Throws ChatHostModuleMissing when the module is not exposed. */
  require(id: string): Readonly<Record<string, unknown>>
  load(id: string): Promise<Readonly<Record<string, unknown>>>
  /** The "id#name" entries from `requires` that this host does not expose. */
  missing(requires: Readonly<Record<string, readonly string[]>>): string[]
}

export class ChatHostModuleMissing extends Error {
  constructor(readonly moduleId: string) {
    super(`Chat host module "${moduleId}" is not available`)
    this.name = 'ChatHostModuleMissing'
  }
}
