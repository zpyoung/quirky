import { randomUUID } from 'node:crypto'
import { agentChatPermissionModes } from '../../shared/agent-chat-permission-mode'
import { BRAINSTORM_INSTRUCTIONS_MAX_LENGTH } from '../../shared/agent-session-brainstorm/brainstorm-events'
import type { StructuredAgentId } from '../../shared/agent-session-provider-handle'
import { narrowStructuredLaunchSeedOptions } from '../../shared/native-chat-session-option-defaults'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { createStructuredAgentSessionForWorktree } from '../runtime/rpc/methods/structured-agent-session-create'

const CALLER = { callerKey: 'host:workstream-pipeline-brainstorm' }

export async function preparePipelineBrainstorm(
  runtime: QuirkyRuntimeService,
  args: {
    agent: StructuredAgentId
    worktree: string
    title: string
    idea: string
    instructions: string
    model: string | null
    effort: string | null
  }
): Promise<{ sessionId: string; start: () => Promise<void> }> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('The agent session host is not installed.')
  }
  const sessionId = createStructuredAgentSessionId(args.agent, randomUUID)
  const permissionMode = agentChatPermissionModes(args.agent)?.modes.includes('ask') ? 'ask' : null
  const seed = narrowStructuredLaunchSeedOptions({ model: args.model, effort: args.effort })
  const options = permissionMode ? { ...seed, permissionMode } : seed
  const created = await createStructuredAgentSessionForWorktree({
    runtime,
    ensureHost: async () => host,
    caller: CALLER,
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: args.worktree,
    agent: args.agent,
    ...(options ? { options } : {}),
    atRest: true,
    activate: false
  })
  if (!created.ok) {
    throw new Error(created.refusal.message)
  }
  await host.deps.store.setConversationName(sessionId, args.title).catch(() => undefined)
  return {
    sessionId,
    start: async () => {
      try {
        const started = await host.brainstorms.start(sessionId, {
          idea: args.idea,
          instructions:
            args.instructions.length <= BRAINSTORM_INSTRUCTIONS_MAX_LENGTH ? args.instructions : ''
        })
        if (!started.ok) {
          throw new Error(`Could not start the brainstorm: ${started.reason}`)
        }
      } catch (error) {
        await host.setSessionTabVisibility(sessionId, false)
        await host.close(sessionId, 'user-close')
        throw error
      }
    }
  }
}
