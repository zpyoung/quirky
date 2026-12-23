import { z } from 'zod'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import {
  defaultRequestDigest,
  type PreparedAvatarCall
} from '../../shared/avatar/avatar-verb-definition'
import type { AvatarRpcPort } from './avatar-rpc-port'

const ACTIONS = z.array(PluginRunActionParams.omit({ input: true }).strip())

/** Verifies an action's read-only declaration on its owner host and binds that requirement to dispatch. */
export async function readOnlyPluginCall(
  rpc: AvatarRpcPort,
  hostId: string,
  call: PreparedAvatarCall
): Promise<PreparedAvatarCall | null> {
  if (call.method !== 'plugins.runAction') {
    return null
  }
  const args = PluginRunActionParams.parse(call.params)
  let listing: unknown
  try {
    listing = await rpc.call(hostId, 'plugins.listActions', undefined)
  } catch {
    return null
  }
  const catalog = ACTIONS.safeParse(listing)
  if (!catalog.success) {
    return null
  }
  const matching = catalog.data.filter(
    (action) =>
      action.pluginKey === args.pluginKey &&
      action.projectKey === args.projectKey &&
      action.generation === args.generation &&
      action.version === args.version &&
      action.name === args.name
  )
  if (matching.length !== 1 || matching[0]?.readOnly !== true) {
    return null
  }
  const params = { ...args, readOnly: true }
  return {
    ...call,
    params,
    requestDigest: defaultRequestDigest(call.method, params)
  }
}
