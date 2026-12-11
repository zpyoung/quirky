/**
 * The exited-owner proof and the state-mutation admission held across takeover.
 */
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/powershell-native-argument'
import {
  posixStateMutationGroupRecord,
  posixStateMutationPidRecord
} from '../host-state/quirkyd-state-mutation-owner-record'

/**
 * A lock whose owner file still names `token` once it has been quiet past `quietSeconds`: the
 * caller proved that holder exited, and the steal checks both inside its arbitration (BUG-23).
 * A null token supplies only the mutation guard, for an age- or boot-qualified takeover.
 */
export type InstallLockExitedOwner = Omit<InstallLockOwnerFile, 'token'> & {
  token: string | null
  quietSeconds: number
  mutationLock?: string
}

export function posixCheck(
  lockDir: string,
  exitedOwner: InstallLockExitedOwner | undefined,
  ageVariable: string,
  variableName: string
): string {
  if (!exitedOwner?.token) {
    return `${variableName}=0;`
  }
  const ownerPath = quotePosixShell(`${lockDir.replace(/\/+$/u, '')}/${exitedOwner.fileName}`)
  return (
    `${variableName}=0; if [ "$(cat ${ownerPath} 2>/dev/null)" = ${quotePosixShell(exitedOwner.token)} ] && ` +
    `[ "\${${ageVariable}:-0}" -gt ${exitedOwner.quietSeconds} ] 2>/dev/null; then ${variableName}=1; fi;`
  )
}

export function windowsCheck(
  exitedOwner: InstallLockExitedOwner | undefined,
  ageExpression: string,
  variableName: string
): string {
  if (!exitedOwner?.token) {
    return `${variableName} = $false`
  }
  const ownerPath = `(Join-Path $lock ${powerShellLiteral(exitedOwner.fileName)})`
  return (
    `${variableName} = $false; try { ${variableName} = (${ageExpression} -gt ${exitedOwner.quietSeconds}) -and ` +
    `([System.IO.File]::ReadAllText(${ownerPath}) -ceq ${powerShellLiteral(exitedOwner.token)}) } catch {}`
  )
}

/**
 * Inside the steal claim: takes the state-mutation lock, which a mutation must hold before it
 * rechecks its fence, then rereads the owner and only then the lock's identity, so a heartbeat
 * or a re-owning after the first sample fails the takeover. Any existing mutation lock, live,
 * unverifiable or dead, refuses: its removal could race a mutation taking it over. The steal
 * records itself the way a mutation holder does, so only proof of its exit frees the lock.
 */
export function posixMutationAdmission(
  lockDir: string,
  exitedOwner: InstallLockExitedOwner | undefined,
  identityAssignment: (lockDir: string, variableName: string) => string
): string {
  if (!exitedOwner?.mutationLock) {
    return 'mutation_admitted=1;'
  }
  const ownerPath = quotePosixShell(`${lockDir.replace(/\/+$/u, '')}/${exitedOwner.fileName}`)
  return [
    'mutation_admitted=0;',
    `if mkdir ${quotePosixShell(exitedOwner.mutationLock)} 2>/dev/null; then held_mutation=${quotePosixShell(exitedOwner.mutationLock)};`,
    `owns_mutation=1; ${posixStateMutationPidRecord('"$held_mutation"', 'owns_mutation=0;')}`,
    posixStateMutationGroupRecord('"$held_mutation"'),
    '[ "$owns_mutation" = 1 ] &&',
    ...(exitedOwner.token
      ? [`[ "$(cat ${ownerPath} 2>/dev/null)" = ${quotePosixShell(exitedOwner.token)} ] &&`]
      : []),
    `${identityAssignment(lockDir, 'again_key')} && [ "$again_key" = "$lock_key" ] && mutation_admitted=1;`,
    'fi;'
  ].join(' ')
}

/** Releases only a mutation lock that still names this steal's shell. */
export function posixRelease(exitedOwner: InstallLockExitedOwner | undefined): string {
  return exitedOwner?.mutationLock
    ? ' [ -n "$held_mutation" ] && [ "$(cat "$held_mutation/pid" 2>/dev/null)" = "$$" ] && rm -rf "$held_mutation";'
    : ''
}

/**
 * The Windows admission: the host script's mutation lock is owned by whoever creates its
 * `owner.json` exclusively. This moves a written record into place, so the file never exists
 * empty; its live pid without a creation time reads as unverifiable, as a host-script holder's
 * would, and only the pid's absence frees it.
 */
function windowsMutationAdmission(exitedOwner: InstallLockExitedOwner | undefined): string[] {
  if (!exitedOwner?.mutationLock || !exitedOwner.token) {
    return []
  }
  const mutation = powerShellLiteral(exitedOwner.mutationLock)
  const ownerPath = `(Join-Path $lock ${powerShellLiteral(exitedOwner.fileName)})`
  return [
    '$heldMutation = $null',
    'if ($currentExited) { $currentExited = $false; try {',
    `$null = New-Item -ItemType Directory -Force -Path ${mutation} -ErrorAction Stop`,
    `$mutationOwnerTemp = Join-Path ${mutation} "owner.json.$PID.tmp"`,
    "[System.IO.File]::WriteAllText($mutationOwnerTemp, '{\"pid\":' + $PID + '}')",
    `[System.IO.File]::Move($mutationOwnerTemp, (Join-Path ${mutation} 'owner.json'))`,
    `$heldMutation = ${mutation}`,
    `$ownerNow = [System.IO.File]::ReadAllText(${ownerPath})`,
    '$again = Get-Item -LiteralPath $lock -ErrorAction Stop',
    '$againIdentity = "$(([DateTimeOffset]$again.LastWriteTimeUtc).ToUnixTimeSeconds()):$($again.CreationTimeUtc.Ticks)"',
    `$currentExited = ($ownerNow -ceq ${powerShellLiteral(exitedOwner.token)}) -and ($againIdentity -eq $lockIdentity)`,
    '} catch {} }'
  ]
}

export function windowsRelease(exitedOwner: InstallLockExitedOwner | undefined): string[] {
  return exitedOwner?.mutationLock
    ? [
        "if ($null -ne $heldMutation) { try { if (([System.IO.File]::ReadAllText((Join-Path $heldMutation 'owner.json')) | ConvertFrom-Json).pid -eq $PID) { Remove-Item -LiteralPath $heldMutation -Recurse -Force -ErrorAction SilentlyContinue } } catch {} }"
      ]
    : []
}

export function windowsClaimCheck(exitedOwner: InstallLockExitedOwner | undefined): string[] {
  return [
    windowsCheck(exitedOwner, '($currentNow - $currentMtime)', '$currentExited'),
    ...windowsMutationAdmission(exitedOwner)
  ]
}
