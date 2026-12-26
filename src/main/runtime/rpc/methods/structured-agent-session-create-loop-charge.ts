import type { AgentSessionMutationResult } from '../../../../shared/agent-session-wire'
import { chargeDirectStart, noteStarted } from '../../../fork-loops/loop-direct-starts'
import { chatAddress, namedChatOrigin } from '../../../fork-loops/loop-nested-start'
import type { RpcContext } from '../core'
import type { PreparedStructuredAgentSessionCreate } from './structured-agent-session-create'

/** Asks the loop of the agent that wants a chat, and charges the loop for the chat. */
export async function chargeStructuredAgentSessionCreate(
  ctx: RpcContext,
  { host, attachParams }: PreparedStructuredAgentSessionCreate
): Promise<
  <T>(
    create: () => Promise<AgentSessionMutationResult<T>>
  ) => Promise<AgentSessionMutationResult<T>>
> {
  const { envelope, location, options, provider, agent } = attachParams
  const { sessionId } = envelope
  // a repeated request opens the chat that the first one made
  const charge = host.deps.store.getRecord(sessionId)
    ? null
    : await chargeDirectStart(ctx, {
        launchId: namedChatOrigin(sessionId).launchId,
        agent: agent ?? provider,
        model: options?.model ?? null
      })
  return async (create) => {
    if (!charge) {
      return create()
    }
    let isMade = false
    try {
      const result = await create()
      isMade = result.ok
      return result
    } finally {
      if (isMade) {
        noteStarted(charge, chatAddress(sessionId, location.workspaceId))
      } else {
        // its session tells whether it was made all the same
        charge.lost()
      }
    }
  }
}
