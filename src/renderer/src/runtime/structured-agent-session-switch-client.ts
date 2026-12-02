import type { AgentSessionHistoryResult } from '../../../shared/agent-session-wire'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  AgentSessionSwitchHarnessResult,
  type AgentSessionSwitchHarnessParams
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { callStructuredAgentSession } from './structured-agent-session-client'

export type StructuredAgentSessionSwitchFields = Omit<AgentSessionSwitchHarnessParams, 'envelope'>

/** The shared result, or `unknown` when the request went out and no readable answer came back, so
 *  the host may or may not have switched. A host refusal is never `unknown`. */
export type StructuredAgentSessionSwitchOutcome =
  | AgentSessionSwitchHarnessResult
  | { status: 'unknown' }

function startFailed(detail?: string): AgentSessionSwitchHarnessResult {
  return { status: 'refused', reason: 'start-failed', ...(detail ? { detail } : {}) }
}

async function readRuntimeFence(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<number | null> {
  const history = await callStructuredAgentSession<AgentSessionHistoryResult>(
    target,
    'agentSession.history',
    { sessionId, direction: 'tail', limit: 1 }
  )
  const fence = history.page.fence ?? (!history.ok ? history.fence : undefined)
  return typeof fence === 'number' ? fence : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The switch result from either reply shape a host may send: bare, or inside the mutation
 *  envelope every other `agentSession` write answers with. */
function readSwitchResult(reply: unknown): StructuredAgentSessionSwitchOutcome {
  if (!isRecord(reply)) {
    return { status: 'unknown' }
  }
  if (reply.ok === false) {
    const refusal = reply.refusal
    return startFailed(
      isRecord(refusal) && typeof refusal.code === 'string' ? refusal.code : undefined
    )
  }
  const parsed = AgentSessionSwitchHarnessResult.safeParse('value' in reply ? reply.value : reply)
  return parsed.success ? parsed.data : { status: 'unknown' }
}

/**
 * Moves the chat to another harness in place. Never rejects. A failure before the switch request
 * leaves the chat where it was (`start-failed`, or `session-not-found` for a session the host has
 * no fence for), as does a mutation refusal. A switch request that throws or whose reply cannot be
 * read is `unknown`: the host may have switched with only the reply lost. Call only against a host
 * advertising `AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY`.
 */
export async function switchStructuredAgentSessionHarness(
  target: RuntimeClientTarget,
  sessionId: string,
  fields: StructuredAgentSessionSwitchFields
): Promise<StructuredAgentSessionSwitchOutcome> {
  let fence: number | null
  try {
    fence = await readRuntimeFence(target, sessionId)
  } catch (error) {
    return startFailed(error instanceof Error ? error.message : undefined)
  }
  if (fence === null) {
    return { status: 'refused', reason: 'session-not-found' }
  }
  try {
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_SWITCH_HARNESS_METHOD,
      {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(createBrowserUuid),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: AGENT_SESSION_SWITCH_HARNESS_METHOD,
            sessionId,
            fields
          })
        },
        ...fields
      }
    )
    return readSwitchResult(reply)
  } catch {
    return { status: 'unknown' }
  }
}
