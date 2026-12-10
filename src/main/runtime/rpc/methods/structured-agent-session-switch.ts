// `agentSession.switchHarness`: move a chat to another harness in place. Additive: a host without it
// lacks the method, and a client hides the harness picker unless the host advertises
// `agent-session.switch-harness.v1`.

import { switchAccountHomeResolves } from '../../structured-agent-switch-account'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  AgentSessionSwitchHarnessParams
} from '../../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { HarnessSwitchAnswer } from '../../../native-chat/harness-switch/harness-switch-admission'
import { defineMethod } from '../core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience,
  structuredCallerFor
} from './structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_SWITCH_METHODS = [
  defineMethod({
    name: AGENT_SESSION_SWITCH_HARNESS_METHOD,
    permission: 'workspace',
    params: AgentSessionSwitchHarnessParams,
    handler: async (params, ctx): Promise<HarnessSwitchAnswer> => {
      requireStructuredAgentAudience(ctx, params.agent)
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      // The authenticated caller's launch limits apply to the mode inherited inside the host lane.
      return host.switchHarness(structuredCallerFor(ctx, 'harness-transition'), params, {
        resolveAccountHome: (agent) => ctx.runtime.resolveStructuredAgentAccountHome(agent),
        accountHomeResolves: (accountHome) => switchAccountHomeResolves(accountHome)
      })
    }
  })
]
