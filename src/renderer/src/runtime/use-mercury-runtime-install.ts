import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY } from '../../../shared/managed-runtime-install'
import { MERCURY_RUNTIME_AGENT, MERCURY_RUNTIME_CAPABILITY } from '../../../shared/mercury-runtime'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from './local-runtime-capabilities'
import {
  observeManagedRuntimeInstall,
  readManagedRuntimeInstall,
  subscribeManagedRuntimeInstalls,
  type ManagedRuntimeInstallSubject
} from './managed-runtime-install-status'
import type { ManagedRuntimeInstallObservation } from './use-managed-runtime-install'

const SUBJECT: ManagedRuntimeInstallSubject = {
  target: { kind: 'local' },
  runtimeId: null,
  agent: MERCURY_RUNTIME_AGENT
}

const capabilityState = (): 'mercury' | 'removable' | 'none' | null => {
  const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
  if (!capabilities) {
    return null
  }
  if (!capabilities.includes(MERCURY_RUNTIME_CAPABILITY)) {
    return 'none'
  }
  return capabilities.includes(MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY) ? 'removable' : 'mercury'
}

const readSnapshot = () => readManagedRuntimeInstall(SUBJECT)

/** The Mercury runtime on this computer, which runs the Avatar. A host that predates Mercury
 *  answers nothing for it, so the row stays hidden there. Subscribes only while `shown`. */
export function useMercuryRuntimeInstall(shown: boolean): ManagedRuntimeInstallObservation {
  const capability = useSyncExternalStore(
    subscribeLocalRuntimeCapabilitiesKnown,
    capabilityState,
    capabilityState
  )
  useEffect(() => {
    if (capability === null) {
      void ensureLocalRuntimeCapabilities()
    }
  }, [capability])
  const supported = capability === 'mercury' || capability === 'removable'
  useEffect(
    () => (supported && shown ? observeManagedRuntimeInstall(SUBJECT) : undefined),
    [supported, shown]
  )
  const snapshot = useSyncExternalStore(subscribeManagedRuntimeInstalls, readSnapshot, readSnapshot)
  return useMemo((): ManagedRuntimeInstallObservation => {
    if (capability === 'none') {
      return { kind: 'inactive' }
    }
    if (!supported || !snapshot) {
      return { kind: 'pending' }
    }
    return { kind: 'active', subject: SUBJECT, snapshot, removable: capability === 'removable' }
  }, [capability, snapshot, supported])
}
