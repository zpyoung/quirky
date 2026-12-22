// Who is sent an agent's published values: only a client that says it reads them. The rows behind
// them are never on a page, so a client without the capability loses nothing it could draw.

import { AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY } from '../../../../shared/agent-session-agent-data'
import type { AgentSessionHistoryResult } from '../../../../shared/agent-session-wire'
import type { RpcContext } from '../core'

export function clientReadsAgentData(
  ctx: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
): boolean {
  // An in-process caller is this build; only a negotiated client can predate the fields.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY) === true
  )
}

export function projectAgentDataHistory(
  ctx: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>,
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  if (clientReadsAgentData(ctx) || result.page.agentData === undefined) {
    return result
  }
  const { agentData: _agentData, ...page } = result.page
  return { ...result, page }
}
