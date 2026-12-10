import { AgentCliUpdateRunParams } from '../../../../shared/rpc-contract/agent-cli-update-params'
import {
  checkAgentCliUpdates,
  runAgentCliUpdate
} from '../../../agent-cli-update/agent-cli-update-service'
import { defineMethod } from '../core'
import { assertMobileMaintenanceAllowed } from '../mobile-maintenance-authority'

export const AGENT_CLI_UPDATE_METHODS = [
  defineMethod({
    name: 'agentCliUpdate.check',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => checkAgentCliUpdates(runtime.requireStore().getSettings())
  }),
  defineMethod({
    name: 'agentCliUpdate.run',
    permission: 'host-admin',
    params: AgentCliUpdateRunParams,
    handler: ({ agent }, context) => {
      assertMobileMaintenanceAllowed(context)
      return runAgentCliUpdate(agent, context.runtime.requireStore().getSettings())
    }
  })
] as const
