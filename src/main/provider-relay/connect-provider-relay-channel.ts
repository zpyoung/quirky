import { DaemonClient } from '../daemon/client'
import {
  daemonEndpointProtocol,
  listDaemonEndpoints,
  preferredDaemonEndpoint
} from '../daemon/daemon-endpoint-generation'
import { endpointIsProvenDead, probeSocketConnect } from '../daemon/daemon-endpoint-probe'
import { getDaemonRuntimeDir } from '../daemon/daemon-launch-paths'
import { retainNewerDaemonRelay } from '../daemon/daemon-newer-relay-custody'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../daemon/daemon-provider-relay-protocol'
import { getDaemonSocketPath, getDaemonTokenPath } from '../daemon/daemon-spawner'
import {
  DaemonProtocolError,
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../daemon/types'
import { ProviderRelayChannel } from './provider-relay-channel'

const CONNECT_TIMEOUT_MS = 5_000

/** Opens an owned socket pair for the current daemon, or exactly the generation named by a lease. */
export async function connectProviderRelayChannel(
  protocolVersion: number = PROTOCOL_VERSION,
  clientId?: string,
  expectedDaemonInstance?: string
): Promise<ProviderRelayChannel | null> {
  const newer = protocolVersion > PROTOCOL_VERSION
  if (
    !Number.isSafeInteger(protocolVersion) ||
    protocolVersion < PROVIDER_RELAY_PROTOCOL_VERSION ||
    (newer
      ? !expectedDaemonInstance
      : protocolVersion !== PROTOCOL_VERSION &&
        !PREVIOUS_DAEMON_PROTOCOL_VERSIONS.some((version) => version === protocolVersion))
  ) {
    return null
  }

  const runtimeDir = getDaemonRuntimeDir()
  const preferred = preferredDaemonEndpoint(runtimeDir, protocolVersion)
  if (!expectedDaemonInstance) {
    return connectAtEndpoint(runtimeDir, preferred, protocolVersion, clientId)
  }
  const candidates = new Set([preferred, protocolVersion])
  for (const candidate of await listDaemonEndpoints(runtimeDir)) {
    if (daemonEndpointProtocol(candidate) === protocolVersion) {
      candidates.add(candidate)
    }
  }
  let uncertain: unknown
  for (const candidate of candidates) {
    if (
      endpointIsProvenDead(await probeSocketConnect(getDaemonSocketPath(runtimeDir, candidate)))
    ) {
      continue
    }
    try {
      const channel = await connectAtEndpoint(
        runtimeDir,
        candidate,
        protocolVersion,
        clientId,
        expectedDaemonInstance
      )
      if (channel) {
        return channel
      }
    } catch (error) {
      uncertain ??= error
    }
  }
  if (uncertain) {
    throw uncertain
  }
  return null
}

async function connectAtEndpoint(
  runtimeDir: string,
  generation: number,
  protocolVersion: number,
  clientId?: string,
  expectedDaemonInstance?: string
): Promise<ProviderRelayChannel | null> {
  const newer = protocolVersion > PROTOCOL_VERSION
  const socketPath = getDaemonSocketPath(runtimeDir, generation)
  const tokenPath = getDaemonTokenPath(runtimeDir, generation)
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion, clientId })
  const releaseNewer = newer ? retainNewerDaemonRelay(runtimeDir, generation) : null
  if (newer && !releaseNewer) {
    throw new DaemonProtocolError('The newer daemon is being stopped')
  }
  try {
    await client.ensureConnectedWithin(CONNECT_TIMEOUT_MS)
    const identity = client.getDaemonIdentity()
    if (!identity) {
      throw new DaemonProtocolError('Provider relay requires an authenticated daemon identity')
    }
    // A different start proves this endpoint lacks the recorded relay, as a dead one does.
    const replaced = expectedDaemonInstance && identity.launchNonce !== expectedDaemonInstance
    if (identity.providerRelay && !replaced) {
      return new ProviderRelayChannel(
        client,
        protocolVersion,
        identity.launchNonce,
        !newer && identity.providerRelayKeep === true,
        identity.providerRelayAcp === true,
        releaseNewer ?? undefined
      )
    }
  } catch (error) {
    client.disconnect()
    releaseNewer?.()
    throw error
  }
  client.disconnect()
  releaseNewer?.()
  return null
}
