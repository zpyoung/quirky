import { useContext } from 'react'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { ChatTurnEnvContext } from './chat-turn-env'

/** The host of the chat around this row, which names its agents; undefined outside a chat. */
export function useChatExecutionHostId(): string | undefined {
  const env = useContext(ChatTurnEnvContext)
  return env ? executionHostIdForStructuredTarget(env.target) : undefined
}
