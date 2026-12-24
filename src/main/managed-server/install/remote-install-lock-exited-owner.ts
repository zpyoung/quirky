/**
 * The steal's exited-holder condition, as each host's command reads it: `*Check` before the steal
 * claim, `*ClaimCheck` inside it, and `*Release` where the claim is cleaned up.
 */
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import { posixExclusiveMkdir } from './remote-exclusive-mkdir'
import {
  posixStateMutationGroupRecord,
  posixStateMutationPidRecord
} from '../host-state/quirkyd-state-mutation-owner-record'

/**
 * A lock whose owner file still names `token` once it has been quiet past `quietSeconds`: the
 * caller proved that holder exited, and the steal checks both inside its arbitration (BUG-23).
 * With `mutationLock`, the steal also holds that state-mutation lock across the takeover, so no
 * mutation can be admitted under the fence it replaces.
 */
export type InstallLockExitedOwner = InstallLockOwnerFile & {
  quietSeconds: number
  mutationLock?: string
}

export function posixCheck(
  lockDir: string,
  exitedOwner: InstallLockExitedOwner | undefined,
  ageVariable: string,
  variableName: string
): string {
  if (!exitedOwner) {
    return `${variableName}=0;`
  }
  const ownerPath = quotePosixShell(`${lockDir.replace(/\/+$/u, '')}/${exitedOwner.fileName}`)
  return (
    `${variableName}=0; if [ "$(cat ${ownerPath} 2>/dev/null)" = ${quotePosixShell(exitedOwner.token)} ] && ` +
    `[ "\${${ageVariable}:-0}" -gt ${exitedOwner.quietSeconds} ] 2>/dev/null; then ${variableName}=1; fi;`
  )
}

/**
 * Inside the steal claim: takes the state-mutation lock, which a mutation must hold before it
 * rechecks its fence, then rereads the owner and only then the lock's identity, so a heartbeat
 * or a re-owning after the first sample fails the takeover. Any existing mutation lock, live,
 * unverifiable or dead, refuses: its removal could race a mutation taking it over. The steal
 * records itself the way a mutation holder does, so only proof of its exit frees the lock.
 */
function posixMutationAdmission(
  lockDir: string,
  exitedOwner: InstallLockExitedOwner | undefined,
  identityAssignment: (lockDir: string, variableName: string) => string
): string {
  if (!exitedOwner?.mutationLock) {
    return ''
  }
  const ownerPath = quotePosixShell(`${lockDir.replace(/\/+$/u, '')}/${exitedOwner.fileName}`)
  return [
    'if [ "$current_exited" = 1 ]; then current_exited=0;',
    `if ${posixExclusiveMkdir(quotePosixShell(exitedOwner.mutationLock))}; then held_mutation=${quotePosixShell(exitedOwner.mutationLock)};`,
    `owns_mutation=1; ${posixStateMutationPidRecord('"$held_mutation"', 'owns_mutation=0;')}`,
    posixStateMutationGroupRecord('"$held_mutation"'),
    `[ "$owns_mutation" = 1 ] && [ "$(cat ${ownerPath} 2>/dev/null)" = ${quotePosixShell(exitedOwner.token)} ] &&`,
    `${identityAssignment(lockDir, 'again_key')} && [ "$again_key" = "$lock_key" ] && current_exited=1;`,
    'fi; fi;'
  ].join(' ')
}

/** Releases only a mutation lock that still names this steal's shell. */
export function posixRelease(exitedOwner: InstallLockExitedOwner | undefined): string {
  return exitedOwner?.mutationLock
    ? ' [ -n "$held_mutation" ] && [ "$(cat "$held_mutation/pid" 2>/dev/null)" = "$$" ] && rm -rf "$held_mutation";'
    : ''
}

export function posixClaimCheck(
  lockDir: string,
  exitedOwner: InstallLockExitedOwner | undefined,
  identityAssignment: (lockDir: string, variableName: string) => string
): string {
  return [
    posixCheck(lockDir, exitedOwner, 'current_age', 'current_exited'),
    posixMutationAdmission(lockDir, exitedOwner, identityAssignment)
  ].join(' ')
}
