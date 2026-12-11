import {
  createPairedE2EEFramingPolicy,
  type PairedE2EEFramingPolicy
} from '../../../src/shared/paired-e2ee-framing-policy'
import {
  getHostE2EEV2Requirement,
  hydrateE2EEV2HostLatch,
  latchHostToE2EEV2
} from './e2ee-v2-host-latch'

export function createDirectE2EEFramingPolicy(hostPublicKeyB64: string): PairedE2EEFramingPolicy {
  return createPairedE2EEFramingPolicy(hostPublicKeyB64, {
    hydrate: hydrateE2EEV2HostLatch,
    isLatched: (host) => {
      const requirement = getHostE2EEV2Requirement(host)
      if (requirement === 'v2-required') {
        return true
      }
      return requirement === 'not-latched' ? false : null
    },
    latch: latchHostToE2EEV2
  })
}
