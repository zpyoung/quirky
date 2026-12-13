import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY } from '../../../shared/managed-runtime-install'
import { MERCURY_RUNTIME_AGENT, MERCURY_RUNTIME_CAPABILITY } from '../../../shared/mercury-runtime'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import { useAppStore } from '@/store'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from './local-runtime-capabilities'
import {
  observeManagedRuntimeInstall,
  readManagedRuntimeInstall,
  subscribeManagedRuntimeInstalls,
  wakeManagedRuntimeInstall,
  type ManagedRuntimeInstallSubject
} from './managed-runtime-install-status'
import type { ManagedRuntimeInstallObservation } from './use-managed-runtime-install'

export type MercuryCapability = 'removable' | 'installable' | 'none' | null

/** Which host answers for Mercury and whether it can: a host whose capabilities lack Mercury
 *  (an older build) is `none`; one not yet heard from, or a paired server without a verified
 *  runtime id, has no subject yet. */
export function resolveMercuryRuntimeHost(
  target: RuntimeClientTarget,
  capability: MercuryCapability,
  runtimeId: string | null
): { capability: MercuryCapability; subject: ManagedRuntimeInstallSubject | null } {
  const supported = capability === 'installable' || capability === 'removable'
  if (!supported || (target.kind === 'environment' && runtimeId === null)) {
    return { capability, subject: null }
  }
  const host: RuntimeClientTarget =
    target.kind === 'environment'
      ? { kind: 'environment', environmentId: target.environmentId }
      : { kind: 'local' }
  return {
    capability,
    subject: {
      target: host,
      runtimeId: target.kind === 'environment' ? runtimeId : null,
      agent: MERCURY_RUNTIME_AGENT
    }
  }
}

export function mercuryCapabilityOf(
  capabilities: readonly string[] | null | undefined
): MercuryCapability {
  if (!capabilities) {
    return null
  }
  if (!capabilities.includes(MERCURY_RUNTIME_CAPABILITY)) {
    return 'none'
  }
  return capabilities.includes(MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY)
    ? 'removable'
    : 'installable'
}

const localCapability = (): MercuryCapability =>
  mercuryCapabilityOf(readLocalRuntimeCapabilitiesOrUnknown())

/** The Mercury runtime on the host `target` names: this computer, or a paired server that runs
 *  Bots. A host that predates Mercury answers nothing for it, so the row stays hidden there.
 *  Subscribes only while `shown`. */
export function useMercuryRuntimeInstall(
  target: RuntimeClientTarget,
  shown: boolean
): ManagedRuntimeInstallObservation {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const remote = useAppStore((state) =>
    environmentId === null
      ? null
      : lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(environmentId))
  )
  const contactEpoch = useAppStore((state) =>
    environmentId === null
      ? 0
      : (state.runtimeStatusByEnvironmentId.get(environmentId)?.hostContactEpoch ?? 0)
  )
  const local = useSyncExternalStore(
    subscribeLocalRuntimeCapabilitiesKnown,
    localCapability,
    localCapability
  )
  const runtimeId = remote?.runtimeId ?? null
  const remoteCapabilities = remote?.capabilities
  useEffect(() => {
    if (environmentId === null && local === null) {
      void ensureLocalRuntimeCapabilities()
    }
  }, [environmentId, local])
  const { capability, subject } = useMemo(
    () =>
      environmentId === null
        ? resolveMercuryRuntimeHost({ kind: 'local' }, local, null)
        : resolveMercuryRuntimeHost(
            { kind: 'environment', environmentId },
            mercuryCapabilityOf(remoteCapabilities),
            runtimeId
          ),
    [environmentId, local, remoteCapabilities, runtimeId]
  )
  useEffect(
    () => (subject && shown ? observeManagedRuntimeInstall(subject) : undefined),
    [subject, shown]
  )
  // The host answering again after an outage resubscribes at once, not after its backoff.
  useEffect(() => {
    if (subject) {
      wakeManagedRuntimeInstall(subject)
    }
  }, [subject, contactEpoch])
  const snapshot = useSyncExternalStore(
    subscribeManagedRuntimeInstalls,
    () => (subject ? readManagedRuntimeInstall(subject) : null),
    () => (subject ? readManagedRuntimeInstall(subject) : null)
  )
  return useMemo((): ManagedRuntimeInstallObservation => {
    if (capability === 'none') {
      return { kind: 'inactive' }
    }
    if (!subject || !snapshot) {
      return { kind: 'pending' }
    }
    return { kind: 'active', subject, snapshot, removable: capability === 'removable' }
  }, [capability, snapshot, subject])
}
