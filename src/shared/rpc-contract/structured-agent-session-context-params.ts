// `agentSession.context` reads a chat's pinned context, `agentSession.contextChange` changes it.

import { z } from 'zod'
import { chatContextChangeSchema } from '../chat-context/chat-context'
import { Identifier } from './structured-agent-session-params'

export const AGENT_SESSION_CONTEXT_METHOD = 'agentSession.context' as const
export const AGENT_SESSION_CONTEXT_CHANGE_METHOD = 'agentSession.contextChange' as const

export const AgentSessionContextParams = z
  .object({ sessionId: Identifier('Invalid session id') })
  .strict()

export const AgentSessionContextChangeParams = z
  .object({ sessionId: Identifier('Invalid session id'), change: chatContextChangeSchema })
  .strict()
