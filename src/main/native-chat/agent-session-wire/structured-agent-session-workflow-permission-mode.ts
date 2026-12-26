import { randomUUID } from 'node:crypto'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-chat-permission-mode'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import { WORKFLOW_CALLER_KEY } from '../workflows/chat-host'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'

/** Send admission replaces a child in the wrong mode after checking the owner's fence. */
export async function setWorkflowPermissionMode(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'setOption'>,
  sessionId: string,
  mode: string,
  now: number
): Promise<void> {
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: mode }
  const result = await host.setOption(
    { callerKey: WORKFLOW_CALLER_KEY },
    {
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID, now),
        expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId,
          fields
        })
      },
      ...fields
    }
  )
  if (!result.ok) {
    throw new Error(`The chat permission mode could not be set: ${result.refusal.message}`)
  }
}
