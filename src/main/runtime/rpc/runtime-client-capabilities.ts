import type { RuntimeCapability } from '../../../shared/protocol-version'
import { REMOTE_RUNTIME_CLIENT_CAPABILITIES_MAX } from '../../../shared/remote-runtime-client-capabilities'

export function parseRuntimeClientCapabilities(value: unknown): readonly RuntimeCapability[] {
  if (!Array.isArray(value) || value.length > REMOTE_RUNTIME_CLIENT_CAPABILITIES_MAX) {
    return []
  }
  const capabilities = value.filter(
    (capability): capability is RuntimeCapability =>
      typeof capability === 'string' && capability.length > 0 && capability.length <= 128
  )
  return capabilities.length === value.length ? capabilities : []
}
