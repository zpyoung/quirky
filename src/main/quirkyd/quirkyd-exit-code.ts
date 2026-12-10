import { QuirkydBindAddressError } from '../../shared/quirkyd-bind-address'
import { QuirkydBundledRuntimeError } from './quirkyd-bundled-runtime'
import { QuirkydInstanceLockError } from './quirkyd-data-root-privacy'
import { ProfileStateAccessError } from '../persistence/profile-state/profile-state-access'
import { QUIRKYD_EXIT_CONFIGURATION } from './quirkyd-configuration-exit'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/single-instance-exit-code'
import { QUIRKYD_EXIT_TERMINALS_NOT_DURABLE } from '../../shared/serve-supervised-terminal-durability'
import { QuirkydTerminalsNotDurableError } from './quirkyd-serve-supervision'

export const QUIRKYD_EXIT_FAILED = 1

/** Configuration faults cannot be repaired by a supervisor restart. */
export function resolveQuirkydExitCode(error: unknown): number {
  // Why the already-running code: a supervisor waits for that holder instead of giving up on it.
  if (
    error instanceof QuirkydInstanceLockError &&
    error.code === 'quirkyd_instance_lock_holder_unverifiable'
  ) {
    return SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE
  }
  if (error instanceof QuirkydTerminalsNotDurableError) {
    return QUIRKYD_EXIT_TERMINALS_NOT_DURABLE
  }
  return error instanceof QuirkydInstanceLockError ||
    error instanceof QuirkydBindAddressError ||
    error instanceof QuirkydBundledRuntimeError ||
    error instanceof ProfileStateAccessError
    ? QUIRKYD_EXIT_CONFIGURATION
    : QUIRKYD_EXIT_FAILED
}
