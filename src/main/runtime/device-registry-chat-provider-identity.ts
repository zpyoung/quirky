import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../shared/agent-session-runtime-capabilities'
import type { RuntimeCapability } from '../../shared/protocol-version'
import type { DeviceRegistry } from './device-registry'

/** Keeps the phone's push wording in step with what its latest connection declared. */
export function recordChatProviderIdentity(
  registry: Pick<DeviceRegistry, 'setChatProviderIdentity'> | null | undefined,
  deviceId: string,
  clientCapabilities: readonly RuntimeCapability[]
): void {
  try {
    registry?.setChatProviderIdentity(
      deviceId,
      clientCapabilities.includes(CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY)
    )
  } catch (error) {
    // Wording only: a failed write must not drop the connection.
    console.error('[runtime] Failed to record chat identity capability:', error)
  }
}
