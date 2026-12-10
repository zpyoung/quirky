import type { RpcResponse } from '../rpc/core'
import type { DeviceScope } from '../device-registry'

// Why: status.get has no per-connection context in the dispatcher, so stamp the scope here at the transport boundary.
export function injectDeviceScope(response: string, scope: DeviceScope): string {
  try {
    const parsed = JSON.parse(response) as RpcResponse
    if (parsed.ok !== true || typeof parsed.result !== 'object' || parsed.result === null) {
      return response
    }
    ;(parsed.result as Record<string, unknown>).deviceScope = scope
    return JSON.stringify(parsed)
  } catch {
    return response
  }
}
