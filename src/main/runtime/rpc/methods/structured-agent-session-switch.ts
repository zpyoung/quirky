// `agentSession.switchHarness`: move a chat to another harness in place. Additive: a host without it
// lacks the method, and a client hides the harness picker unless the host advertises
// `agent-session.switch-harness.v1`.

import { stat } from 'node:fs/promises'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session-account-home'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  AgentSessionSwitchHarnessParams
} from '../../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { HarnessSwitchAnswer } from '../../../native-chat/harness-switch/harness-switch-admission'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { defineMethod } from '../core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'

type OpenCodeAccountReader = {
  list: (provider: 'opencode') => { accounts: readonly { id: string }[] }
}

/** Whether a segment's own account still exists on this host: its directory, or its managed OpenCode
 *  profile; the user's own OpenCode environment is always there. */
export async function switchAccountHomeResolves(
  accountHome: AgentSessionAccountHome,
  managedAccounts: () => OpenCodeAccountReader = getManagedDataAccountService
): Promise<boolean> {
  if (isLegacyAgentSessionAccountHome(accountHome)) {
    return stat(accountHome.path).then(
      () => true,
      () => false
    )
  }
  if (accountHome.locator.kind === 'unmanaged') {
    return true
  }
  const profileId = accountHome.locator.managedProfileId.toLowerCase()
  try {
    return managedAccounts()
      .list('opencode')
      .accounts.some((account) => account.id.toLowerCase() === profileId)
  } catch {
    return false
  }
}

export const STRUCTURED_AGENT_SESSION_SWITCH_METHODS = [
  defineMethod({
    name: AGENT_SESSION_SWITCH_HARNESS_METHOD,
    permission: 'workspace',
    params: AgentSessionSwitchHarnessParams,
    handler: async (params, ctx): Promise<HarnessSwitchAnswer> => {
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      return host.switchHarness(structuredCallerFor(ctx), params, {
        resolveAccountHome: (agent) => ctx.runtime.resolveStructuredAgentAccountHome(agent),
        accountHomeResolves: (accountHome) => switchAccountHomeResolves(accountHome)
      })
    }
  })
]
