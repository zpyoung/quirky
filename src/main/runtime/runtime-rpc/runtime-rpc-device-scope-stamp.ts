import type { RpcResponse } from '../rpc/core'
import type { DeviceScope } from '../device-registry'

// Why: the dispatcher does not know the authenticated WebSocket or its listener.
export function injectDeviceScope(
  response: string,
  scope: DeviceScope,
  directAddresses?: string[]
): string {
  try {
    const parsed = JSON.parse(response) as RpcResponse
    if (parsed.ok !== true || typeof parsed.result !== 'object' || parsed.result === null) {
      return response
    }
    return JSON.stringify({
      ...parsed,
      result: {
        ...parsed.result,
        deviceScope: scope,
        ...(directAddresses ? { directAddresses } : {})
      }
    })
  } catch {
    return response
  }
}
