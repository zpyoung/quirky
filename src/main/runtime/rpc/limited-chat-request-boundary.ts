import { isLimitedChatSession } from '../../native-chat/limited-chat-session-gate'
import type { RpcRequest } from './core'
import { recordField } from './public-call-resolvers'

const PIPELINES_PLUGIN = 'quirky.pipelines'
const STAGE_TOOLS: ReadonlySet<unknown> = new Set(['stage_advance', 'stage_verdict'])

/** What `quirky plugin call quirky.pipelines stage_advance` and `stage_verdict` send. */
function isStageCall({ method, params }: RpcRequest): boolean {
  if (method === 'status.get' || method === 'plugins.list') {
    return true
  }
  const call = recordField(params, 'request')
  const kind = recordField(call, 'method')
  return (
    method === 'plugins.tools' &&
    recordField(params, 'pluginKey') === PIPELINES_PLUGIN &&
    (kind === 'list' || (kind === 'call' && STAGE_TOOLS.has(recordField(call, 'name'))))
  )
}

/**
 * The refusal for a `quirky` command run by the agent of a chat with a limit, or null. A command can
 * start other agents, which that chat's limit doesn't count, so only the calls named here pass.
 */
export function refuseLimitedChatRequest(request: RpcRequest): string | null {
  const isLimited = [
    recordField(request.orchestrationCompatibilityEvidence, 'agentSessionId'),
    recordField(request.caller, 'agentSessionId')
  ].some((sessionId) => typeof sessionId === 'string' && isLimitedChatSession(sessionId))
  return isLimited && !isStageCall(request)
    ? "This chat was started with limits or without the person's own settings, so its agent can't use this Quirky command. Nothing was done."
    : null
}
