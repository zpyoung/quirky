import { defineMethod } from '../core'
import type { RpcContext } from '../core'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'
import { CurrentRequestsParams } from '../../../../shared/rpc-contract/agent-session-current-requests-params'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../shared/agent-session-current-requests-capability'
import { agentSessionRefusalError } from '../../../../shared/agent-session-wire-refusals'
import { hasUserTransportProvenance } from '../user-transport-provenance'
import { findWorkstreamService } from './fork-workstreams/workstream-rpc-caller'

export function clientReadsCurrentRequests(
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY) === true
  )
}

export const STRUCTURED_AGENT_SESSION_CURRENT_REQUESTS_METHODS = [
  defineMethod({
    name: 'agentSession.currentRequests',
    permission: 'workspace',
    params: CurrentRequestsParams,
    handler: async (params, ctx) => {
      if (!clientReadsCurrentRequests(ctx)) {
        throw agentSessionRefusalError('structured_agent_session_unsupported', {
          reason: 'clientCapabilityMissing'
        })
      }
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const workstreams = findWorkstreamService(ctx.runtime)
      return host.readCurrentRequests(
        params,
        workstreams && {
          scopeOf: (record) => workstreams.checkApprovalScope(record),
          owner:
            ctx.orchestrationCaller === undefined &&
            ctx.orchestrationCompatibilityEvidence === undefined &&
            hasUserTransportProvenance(ctx.caller, ctx.clientKind)
        }
      )
    }
  })
]
