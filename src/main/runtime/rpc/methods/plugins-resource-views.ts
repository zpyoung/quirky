import {
  PluginResourceViewChangeParams,
  PluginResourceViewDecideParams,
  PluginResourceViewListParams,
  PluginResourceViewOpenParams
} from '../../../../shared/rpc-contract/plugins-params'
import type { PluginService } from '../../../plugins/plugin-service'
import type { ResourceViewOwner } from '../../../plugins/resource-view-reviews'
import { defineMethod, type RpcContext } from '../core'
import { pairedDevice } from './plugins-live-resources'

/** Only the app at this computer or a paired device speaks for the owner. A command line may be an agent. */
function viewOwner(context: RpcContext): ResourceViewOwner {
  return context.caller?.kind === 'desktop' && context.pairedDeviceId === undefined
    ? { kind: 'desktop' }
    : { kind: 'paired', device: pairedDevice(context) }
}

export function resourceViewMethods(
  serviceForCall: () => Pick<PluginService, 'whenReady' | 'workflows'>
) {
  const reviews = async () => {
    const service = serviceForCall()
    await service.whenReady()
    return service.workflows.liveResources.views.reviews
  }
  return [
    defineMethod({
      name: 'plugins.resourceViews.list',
      params: PluginResourceViewListParams,
      permission: 'workspace',
      handler: async (params, context) => {
        const owner = viewOwner(context)
        return (await reviews()).list(owner, params)
      }
    }),
    defineMethod({
      name: 'plugins.resourceViews.open',
      params: PluginResourceViewOpenParams,
      permission: 'workspace',
      handler: async (params, context) => {
        const owner = viewOwner(context)
        return (await reviews()).open(owner, params, params)
      }
    }),
    defineMethod({
      name: 'plugins.resourceViews.decide',
      params: PluginResourceViewDecideParams,
      permission: 'workspace',
      handler: async (params, context) => {
        const owner = viewOwner(context)
        return (await reviews()).decide(owner, params, params)
      }
    }),
    defineMethod({
      name: 'plugins.resourceViews.change',
      params: PluginResourceViewChangeParams,
      permission: 'workspace',
      handler: async (params, context) => {
        const owner = viewOwner(context)
        return (await reviews()).change(owner, params, params)
      }
    })
  ] as const
}
