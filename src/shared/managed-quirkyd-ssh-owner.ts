import type { SshTarget, SshTargetOwner } from './ssh-types'

/** The runtime id phase-3 builds wrote into `owner` before the fence moved to `quirkydFence`. */
const LEGACY_MANAGED_QUIRKYD_RUNTIME_ID_PREFIX = 'managed-quirkyd:'

/** The managed Quirky server this host serves, or null for a direct SSH host. */
export function getManagedQuirkydFenceEnvironmentId(
  target: Pick<SshTarget, 'quirkydFence'> | undefined
): string | null {
  return target?.quirkydFence?.environmentId || null
}

/** Every server id a managed-host claim names: its fence and any unfinished setup. */
export function getManagedQuirkydClaimEnvironmentIds(
  target: Pick<SshTarget, 'quirkydFence' | 'quirkydProvisioning'>
): string[] {
  return [target.quirkydFence?.environmentId, target.quirkydProvisioning?.requestId].filter(
    (id): id is string => id !== undefined
  )
}

/** Reads a legacy `owner` fence, only to migrate it to `quirkydFence` on load. */
export function getLegacyManagedQuirkydOwnerEnvironmentId(
  owner: SshTargetOwner | undefined
): string | null {
  if (!owner?.runtimeId.startsWith(LEGACY_MANAGED_QUIRKYD_RUNTIME_ID_PREFIX)) {
    return null
  }
  return owner.runtimeId.slice(LEGACY_MANAGED_QUIRKYD_RUNTIME_ID_PREFIX.length) || null
}

export function isEphemeralRuntimeSshOwner(owner: SshTargetOwner | undefined): boolean {
  return (
    owner?.type === 'on-demand-runtime' && getLegacyManagedQuirkydOwnerEnvironmentId(owner) === null
  )
}

/** Every VM a recipe makes shares its label, so the runtime id keeps their server names unique. */
export function managedQuirkydServerName(target: Pick<SshTarget, 'label' | 'owner'>): string {
  const runtimeId = isEphemeralRuntimeSshOwner(target.owner) ? target.owner?.runtimeId : undefined
  return runtimeId ? `${target.label} VM ${runtimeId.slice(-8)}` : target.label
}
