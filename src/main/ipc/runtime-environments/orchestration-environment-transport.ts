import { getAppEnvironment } from '../../../shared/app-environment'
import { getPreferredPairedRuntimeConnection } from '../../../shared/runtime-environments'
import { resolveEnvironment } from '../../../shared/runtime-environment-store'
import { readEnvironmentStoreRecords } from '../../../shared/runtime-environment-store-records'
import {
  fingerprintOrchestrationPeer,
  type OrchestrationEnvironmentTransport
} from '../../runtime/orchestration/environment-transport'

/** Dials this host's paired servers for cross-server orchestration; host-free, so desktop and quirkyd share it. */
export function createOrchestrationEnvironmentTransport(): OrchestrationEnvironmentTransport {
  // Read per call: the desktop settles userData casing only after app.setName.
  const registryRoot = (): string => getAppEnvironment().getPath('userData')
  return {
    resolve: (selector) => {
      const environment = resolveEnvironment(registryRoot(), selector)
      const connection = getPreferredPairedRuntimeConnection(environment)
      return {
        environmentId: environment.id,
        name: environment.name,
        peerFingerprint: fingerprintOrchestrationPeer(connection.hostPublicKeyB64),
        pairingRevision: environment.pairingRevision ?? environment.createdAt
      }
    },
    hasEnvironment: (id) => {
      const records = readEnvironmentStoreRecords(registryRoot())
      return (
        records.environments.some((record) => record.id === id) ||
        records.unreadable.some((record) => record.id === undefined || record.id === id)
      )
    },
    // Loaded on first dial: the routing graph is large and most hosts never place remote workers.
    call: async (selector, method, params, timeoutMs, envelope, expectedPairingRevision) =>
      (await import('./runtime-environment-transport-routing')).callRuntimeEnvironment(
        registryRoot(),
        selector,
        method,
        params,
        timeoutMs,
        expectedPairingRevision,
        envelope
      )
  }
}
