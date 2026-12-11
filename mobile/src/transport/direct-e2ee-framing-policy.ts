import {
  createPairedE2EEFramingPolicy,
  type PairedE2EEFramingPolicy
} from '../../../src/shared/paired-e2ee-framing-policy'
import {
  hydrateE2EEV2HostLatch,
  isHostLatchedToE2EEV2,
  latchHostToE2EEV2,
  needsLegacyE2EEStatusCheck,
  releaseHostAfterLegacyE2EEStatus
} from './e2ee-v2-host-latch'

export type DirectE2EEFramingPolicy = PairedE2EEFramingPolicy & {
  takeLegacyStatusCheck: () => boolean
  mayReadLegacyStatus: () => boolean
  releaseAfterLegacyStatus: () => void
}

export function createDirectE2EEFramingPolicy(hostPublicKeyB64: string): DirectE2EEFramingPolicy {
  const policy = createPairedE2EEFramingPolicy(hostPublicKeyB64, {
    hydrate: hydrateE2EEV2HostLatch,
    isLatched: isHostLatchedToE2EEV2,
    latch: latchHostToE2EEV2
  })
  let checkPending = false
  let checkAttempted = false
  const mayReadLegacyStatus = (): boolean => needsLegacyE2EEStatusCheck(hostPublicKeyB64)
  return {
    ...policy,
    helloRefusalIsAuthFailure: () =>
      policy.helloRefusalIsAuthFailure() && (checkAttempted || !mayReadLegacyStatus()),
    noteV2HelloRefused: () => {
      policy.noteV2HelloRefused()
      if (!checkAttempted && mayReadLegacyStatus()) {
        checkPending = true
      }
    },
    takeLegacyStatusCheck: () => {
      if (!checkPending) {
        return false
      }
      checkPending = false
      checkAttempted = true
      return mayReadLegacyStatus()
    },
    mayReadLegacyStatus,
    releaseAfterLegacyStatus: () => releaseHostAfterLegacyE2EEStatus(hostPublicKeyB64)
  }
}
