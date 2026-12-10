import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/structured-agent-session-mutation'
import { structuredSessionOperationId } from './structured-agent-session-operation-id'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'

export type StructuredAgentSessionOwnerCallOutcome<T> =
  | { kind: 'done'; value: T }
  /** The chat has no runtime fence yet, so nothing was sent. */
  | { kind: 'not-started' }
  | { kind: 'failed'; error: unknown }

/**
 * One owner call to a method whose host answers with its value directly, not with the
 * `AgentSessionMutationResult` envelope `agentSession.send` and its kin use. The call is fenced and
 * idempotent like any structured-session write, and its reply is kept even when the call itself
 * moved the fence, as a brainstorm start does when it changes the chat's permission mode.
 */
export async function callStructuredAgentSessionOwnerMethod<T>(input: {
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null
  method: string
  fields: Record<string, unknown>
}): Promise<StructuredAgentSessionOwnerCallOutcome<T>> {
  const { target, sessionId, fence, method, fields } = input
  if (fence === null) {
    return { kind: 'not-started' }
  }
  try {
    const value = await callStructuredAgentSession<T>(target, method, {
      envelope: {
        sessionId,
        clientOperationId: structuredSessionOperationId(),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
      },
      ...fields
    })
    return { kind: 'done', value }
  } catch (error) {
    return { kind: 'failed', error }
  }
}
