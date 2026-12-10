import { createContext } from 'react'
import type { NativeChatSubagentDetails } from '../../../../../shared/native-chat-subagent-details'

export const ChatSubagentDetailsContext = createContext<{
  details: ReadonlyMap<string, NativeChatSubagentDetails>
  open: (agentId: string, opener: HTMLElement) => void
} | null>(null)
