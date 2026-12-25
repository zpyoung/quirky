import { defineMethod, type RpcContext } from '../core'
import type { PluginService } from '../../../plugins/plugin-service'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { piDurableModelAccess } from '../../../pi-durable/durable-model-access'
import { pluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import type {
  PluginAgentModelOutcome,
  PluginAgentModels
} from '../../../../shared/plugins/plugin-agent-model'
import {
  PluginAgentModelsParams,
  PluginApproveAgentModelParams,
  PluginRemoveAgentModelParams
} from '../../../../shared/rpc-contract/plugins-params'
import { structuredAgentRoster } from '../../structured-agent-roster'
import { refuseAllButLocalPerson } from '../local-person-guard'

/** Pickers read the saved listing, and an agent's first model is what gives it one to read. */
function relistModels(agent: string): void {
  agentModelCatalogStore.expireAgent(agent)
  structuredAgentRoster.noteChanged()
}

/** The routes behind `quirky plugin models`, `approve-model` and `remove-model`. They let a plugin's
 *  agent spend a person's money, so they take the same callers as an approval of the agent. */
export function pluginAgentModelMethods(serviceForCall: () => PluginService) {
  const findAgent = async (
    context: RpcContext,
    { pluginKey, agent }: { pluginKey: string; agent?: string }
  ) => {
    refuseAllButLocalPerson(context)
    const service = serviceForCall()
    await service.whenReady()
    const rows = (await service.approvals.rows()).filter(
      (row) =>
        row.pluginKey === pluginKey &&
        row.subject.kind === 'agent' &&
        row.agent?.driver === 'pi-durable' &&
        (agent === undefined || row.subject.id === agent)
    )
    const [row] = rows
    if (!row || rows.length > 1) {
      throw new Error(row ? 'plugin_agent_ambiguous' : 'plugin_agent_takes_no_models')
    }
    return { id: pluginAgentId(pluginKey, row.subject.id), title: row.title }
  }
  const change = async (
    context: RpcContext,
    request: { pluginKey: string; agent?: string },
    apply: (agent: { id: string; title: string }) => PluginAgentModelOutcome
  ): Promise<PluginAgentModelOutcome> => {
    const agent = await findAgent(context, request)
    // An agent's shell looks like yours here, so only a headless host with no window decides.
    if (!context.runtime.isPluginOwnerHeadless()) {
      return { kind: 'needs-headless-host' }
    }
    const outcome = apply(agent)
    if (outcome.kind === 'saved') {
      relistModels(agent.id)
    }
    return outcome
  }
  return [
    defineMethod({
      name: 'plugins.agentModels',
      permission: 'host-admin',
      params: PluginAgentModelsParams,
      handler: async (params, context): Promise<PluginAgentModels> => {
        const { id, title } = await findAgent(context, params)
        return piDurableModelAccess().summary(id, title)
      }
    }),
    defineMethod({
      name: 'plugins.approveAgentModel',
      permission: 'host-admin',
      params: PluginApproveAgentModelParams,
      handler: (params, context) =>
        change(context, params, ({ id, title }) =>
          piDurableModelAccess().approve(id, title, params)
        )
    }),
    defineMethod({
      name: 'plugins.removeAgentModel',
      permission: 'host-admin',
      params: PluginRemoveAgentModelParams,
      handler: (params, context) =>
        change(context, params, ({ id, title }) =>
          piDurableModelAccess().remove(id, title, params.model)
        )
    })
  ]
}
