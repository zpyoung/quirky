import type { SshManagedServerStatus } from './ssh-types'

/** A host its Quirky server doesn't serve, so this desktop can't open Quirky terminals there. */
export function isSshHostMoveBlocked(status: SshManagedServerStatus | undefined): boolean {
  return status?.kind === 'relay'
}
