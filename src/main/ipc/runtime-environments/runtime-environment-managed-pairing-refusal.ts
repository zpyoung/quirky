/** A server managed over SSH refused this desktop's token: pair again over SSH, or say why not. */
import { errorMessage } from '../../../shared/error-message'
import { resolveEnvironment } from '../../../shared/runtime-environment-store'
import { getQuirkydSshDeployment } from '../../../shared/runtime-environments'
import { managedQuirkydRefusalNeedingUserCode } from '../../managed-server/lifecycle/quirkyd-managed-tunnel-identity'
import {
  managedQuirkydPairingFailureStands,
  recoverRefusedManagedQuirkydPairing
} from '../../managed-server/lifecycle/quirkyd-managed-tunnel'
import { getRuntimeEnvironmentStatusOwner } from './runtime-environment-request-connections'

/** Null for anything but a server managed over SSH; other servers are paired by their user. */
export function recoverRefusedManagedPairing(
  userDataPath: string,
  environmentId: string,
  recover: typeof recoverRefusedManagedQuirkydPairing = recoverRefusedManagedQuirkydPairing
): Promise<'built' | 'repaired'> | null {
  try {
    if (!getQuirkydSshDeployment(resolveEnvironment(userDataPath, environmentId))) {
      return null
    }
  } catch {
    return null
  }
  return recover(userDataPath, environmentId)
}

/** Null keeps the usual reconnect; otherwise whether the refused socket should retry. */
export function handleManagedSharedControlRefusal(
  userDataPath: string,
  environmentId: string,
  recover: typeof recoverRefusedManagedQuirkydPairing = recoverRefusedManagedQuirkydPairing,
  failureStands: typeof managedQuirkydPairingFailureStands = managedQuirkydPairingFailureStands
): Promise<'retry' | 'stop'> | null {
  const recovery = recoverRefusedManagedPairing(userDataPath, environmentId, recover)
  if (!recovery) {
    return null
  }
  return recovery.then(
    // A re-pair retired this socket for one on the new pairing; otherwise retry with backoff.
    (outcome) => (outcome === 'repaired' ? 'stop' : 'retry'),
    (error: unknown) => {
      // Why fenced: a newer pairing stored meanwhile has a successor owner this failure never judged.
      const code = managedQuirkydRefusalNeedingUserCode(error)
      if (code && error instanceof Error && failureStands(userDataPath, environmentId)) {
        // Why stop: the verdict stands until the user connects again.
        try {
          getRuntimeEnvironmentStatusOwner(userDataPath, environmentId).authenticationRejected(
            error.message,
            code
          )
        } catch {
          // Removed while it re-paired: nothing is left to report on.
        }
        return 'stop'
      }
      // Lost contact or a foreign answer is not a verdict on the pairing.
      console.warn(
        '[runtime-environments] Could not re-pair the managed Quirky server:',
        errorMessage(error)
      )
      return 'retry'
    }
  )
}
