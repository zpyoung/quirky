import {
  PluginLiveResourceAcknowledgeParams,
  PluginLiveResourceReleaseParams,
  PluginLiveResourceSubscribeParams
} from '../../../../shared/rpc-contract/plugins-params'
import type { PairedDevice } from '../../../plugins/paired-live-resource-streams'
import type { PluginService } from '../../../plugins/plugin-service'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'

export function pairedDevice({ caller, pairedAccess }: RpcContext): PairedDevice {
  if (caller?.kind !== 'paired-device' || !pairedAccess) {
    throw new Error('scope_denied')
  }
  return { deviceId: caller.deviceId, ...pairedAccess }
}

export function pairedLiveResourceMethods(
  serviceForCall: () => Pick<PluginService, 'whenReady' | 'workflows'>
) {
  const streams = async () => {
    const service = serviceForCall()
    await service.whenReady()
    return service.workflows.liveResources.streams
  }
  return [
    defineStreamingMethod({
      name: 'plugins.liveResources.subscribe',
      params: PluginLiveResourceSubscribeParams,
      permission: 'workspace',
      async handler(params, context, emit) {
        const device = pairedDevice(context)
        const { signal } = context
        if (signal) {
          await (await streams()).serve(device, params, emit, signal)
        }
      }
    }),
    defineMethod({
      name: 'plugins.liveResources.acknowledge',
      params: PluginLiveResourceAcknowledgeParams,
      permission: 'workspace',
      async handler({ stream, sequence }, context) {
        const device = pairedDevice(context)
        return { held: await (await streams()).acknowledge(device, stream, sequence) }
      }
    }),
    defineMethod({
      name: 'plugins.liveResources.release',
      params: PluginLiveResourceReleaseParams,
      permission: 'workspace',
      async handler({ handle }, context) {
        const device = pairedDevice(context)
        ;(await streams()).release(device, handle)
        return { released: true }
      }
    })
  ] as const
}
