import { isRuntimeOwnedSshTargetId, parseExecutionHostId } from '../../../shared/execution-host'
import {
  getManagedQuirkydSshTargetId,
  type ManagedQuirkydEnvironmentSummary
} from '../../../shared/managed-quirkyd-execution-host'
import {
  isEphemeralVmRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../shared/runtime-environments'

/** The hidden SSH target of the recipe VM whose managed server is `hostId`, or null. */
export function getRecipeVmSshTargetForHost(
  environments: readonly ManagedQuirkydEnvironmentSummary[],
  hostId: string | null | undefined
): string | null {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return null
  }
  const environment = environments.find((entry) => entry.id === host.environmentId)
  const targetId = environment ? getManagedQuirkydSshTargetId(environment) : null
  return targetId && isRuntimeOwnedSshTargetId(targetId) ? targetId : null
}

/** The environment of the recipe VM paired as `hostId` by pairing code, or null. */
export function getPairedRecipeVmEnvironmentId(
  environments: readonly (ManagedQuirkydEnvironmentSummary &
    Pick<PublicKnownRuntimeEnvironment, 'source'>)[],
  hostId: string | null | undefined
): string | null {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return null
  }
  const environment = environments.find((entry) => entry.id === host.environmentId)
  return environment &&
    isEphemeralVmRuntimeEnvironment(environment) &&
    getManagedQuirkydSshTargetId(environment) === null
    ? environment.id
    : null
}
