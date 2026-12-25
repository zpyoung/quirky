import { z } from 'zod'
import type { ResourceViewPort } from '../../../src/shared/plugins/resource-view-client'
import { hostStatusProbe } from '../transport/host-status-probe-operations'
import type { RpcClient } from '../transport/rpc-client'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const CONNECTED_ONLY = { failWhenDisconnected: true }
/** The shared client checks each answer, so the phone and the desktop read them alike. */
const answer = z.unknown()

const list = rpcResultOrThrow({
  name: 'plugins.resource-views-list',
  method: 'plugins.resourceViews.list',
  read: rpcResultVariant('resource-views-listed', answer)
})
const open = rpcResultOrThrow({
  name: 'plugins.resource-views-open',
  method: 'plugins.resourceViews.open',
  read: rpcResultVariant('resource-view-opened', answer)
})
const decide = rpcResultOrThrow({
  name: 'plugins.resource-views-decide',
  method: 'plugins.resourceViews.decide',
  read: rpcResultVariant('resource-view-decided', answer)
})
const change = rpcResultOrThrow({
  name: 'plugins.resource-views-change',
  method: 'plugins.resourceViews.change',
  read: rpcResultVariant('resource-view-changed', answer)
})

export function mobileResourceViewPort(client: RpcClient): ResourceViewPort {
  return {
    async capabilities() {
      const reply = hostStatusProbe.interpret(
        await hostStatusProbe.request(client, undefined, CONNECTED_ONLY)
      )
      if (!reply.accepted) {
        throw new Error('The host did not say what it supports.')
      }
      return reply.value.capabilities ?? []
    },
    list: async (params) => list.interpret(await list.request(client, params, CONNECTED_ONLY)),
    open: async (params) => open.interpret(await open.request(client, params, CONNECTED_ONLY)),
    decide: async (params) =>
      decide.interpret(await decide.request(client, params, CONNECTED_ONLY)),
    change: async (params) => change.interpret(await change.request(client, params, CONNECTED_ONLY))
  }
}
