import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import * as exitedOwnerSteal from './remote-install-lock-exited-owner'

const INSTALL_LOCK_BOOT_ID_NAME = '.boot-id'

export function acquireInstallLockParentCommand(remoteRelayDir: string): string {
  return `mkdir -p ${quotePosixShell(remoteRelayDir)}`
}

/** A file the holder writes inside the lock in the same command that creates it. */
export type InstallLockOwnerFile = { fileName: string; token: string }

export function tryCreateInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  owner?: InstallLockOwnerFile
): string {
  return [
    `if ${posixExclusiveMkdir(quotePosixShell(lockDir))}; then`,
    posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
    posixWriteBootIdentity(lockDir, 'current_boot_id'),
    ...posixWriteOwner(lockDir, owner),
    'echo OK;',
    'else echo BUSY; fi'
  ].join(' ')
}

export function probeInstallLockExistsCommand(lockPath: string): string {
  return `test -e ${quotePosixShell(lockPath)} && echo LOCKED || echo OPEN`
}

export function lockAgeSecondsCommand(lockDir: string): string {
  return `${posixLockAgeSecondsAssignment(lockDir)} && echo "$age" || echo`
}

/**
 * Backdates a lock its holder is leaving behind on purpose, so stale-takeover recovery need not
 * wait out the window that only protects a holder still working.
 */
export function orphanInstallLockCommand(lockDir: string): string {
  return `touch -m -t 200001010000 ${quotePosixShell(lockDir)}`
}

/** A takeover writes the new holder's owner file too, so the holder it replaced can tell. */
export function tryStealInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  return posixStealInstallLockCommand(host, lockDir, staleAfterSeconds, owner, exitedOwner)
}

function posixStealInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  return [
    `lock_dir=${quotePosixShell(lockDir)};`,
    'lock_identity() { stat -c %Y:%i "$lock_dir" 2>/dev/null || stat -f %m:%i "$lock_dir" 2>/dev/null; };',
    posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
    `${posixReadBootIdentity(lockDir, 'recorded_boot_id')}`,
    'rebooted=0;',
    'if [ -n "$recorded_boot_id" ] && [ -n "$current_boot_id" ] && [ "$recorded_boot_id" != "$current_boot_id" ]; then rebooted=1; fi;',
    `${posixLockIdentityAssignment(lockDir, 'lock_key')} && mtime=\${lock_key%%:*} && now=$(date +%s) && age=$((now - mtime)) || age=0;`,
    exitedOwnerSteal.posixCheck(lockDir, exitedOwner, 'age', 'exited'),
    `if [ "\${age:-0}" -le ${staleAfterSeconds} ] 2>/dev/null && [ "$rebooted" != 1 ] && [ "$exited" != 1 ]; then echo BUSY; else`,
    'steal_root="$lock_dir.steal";',
    'steal_generation=0;',
    'steal="$steal_root.$steal_generation";',
    'owns_steal=0;',
    'lock_tombstone=;',
    'while [ "$owns_steal" != 1 ]; do',
    `if ${posixExclusiveMkdir('"$steal"')}; then owns_steal=1; break; fi;`,
    `steal_mtime=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_now=$(date +%s) && steal_age=$((steal_now - steal_mtime)) || break;`,
    'if [ "${steal_age:-0}" -le 120 ] 2>/dev/null; then break; fi;',
    'steal_generation=$((steal_generation + 1));',
    'steal="$steal_root.$steal_generation";',
    'done;',
    'if [ "$owns_steal" = 1 ]; then',
    `held_mutation=; replaced_lock=0; trap 'rm -rf "$lock_tombstone" 2>/dev/null || true;${exitedOwnerSteal.posixRelease(exitedOwner)} ${posixCleanStaleStealClaims()} rm -rf "$steal" 2>/dev/null || true;' EXIT;`,
    `${posixLockIdentityAssignment(lockDir, 'current_key')} && current_mtime=\${current_key%%:*} && current_now=$(date +%s) && current_age=$((current_now - current_mtime)) || current_age=0;`,
    `${posixReadBootIdentity(lockDir, 'current_recorded_boot_id')}`,
    'current_rebooted=0;',
    'if [ -n "$current_recorded_boot_id" ] && [ -n "$current_boot_id" ] && [ "$current_recorded_boot_id" != "$current_boot_id" ]; then current_rebooted=1; fi;',
    exitedOwnerSteal.posixClaimCheck(lockDir, exitedOwner, posixLockIdentityAssignment),
    `if [ "$current_key" = "$lock_key" ] && { [ "\${current_age:-0}" -gt ${staleAfterSeconds} ] 2>/dev/null || [ "$current_rebooted" = 1 ] || [ "$current_exited" = 1 ]; }; then`,
    'lock_tombstone="$lock_dir.tombstone.$$.$(date +%s)";',
    'if [ ! -e "$lock_tombstone" ] && mv "$lock_dir" "$lock_tombstone" 2>/dev/null; then',
    `if ${posixExclusiveMkdir('"$lock_dir"')}; then`,
    posixWriteBootIdentity(lockDir, 'current_boot_id'),
    ...posixWriteOwner(lockDir, owner),
    'replaced_lock=1;',
    'if [ "$current_rebooted" = 1 ]; then echo REBOOT_OK; elif [ "$current_exited" = 1 ]; then echo EXITED_OWNER_OK; else echo OK; fi;',
    'else echo BUSY; fi; else echo BUSY; fi;',
    'else echo BUSY; fi;',
    'else echo BUSY; fi; fi'
  ].join(' ')
}

function posixCleanStaleStealClaims(): string {
  return [
    'if [ "$replaced_lock" = 1 ]; then',
    'cleanup_generation=$steal_generation;',
    'while [ "$cleanup_generation" -gt 0 ]; do',
    'cleanup_generation=$((cleanup_generation - 1));',
    'cleanup_claim="$steal_root.$cleanup_generation";',
    // pin the old directory so a concurrent replacement never loses its ownership marker.
    'if (cd "$cleanup_claim" 2>/dev/null &&',
    'cleanup_mtime=$(stat -c %Y . 2>/dev/null || stat -f %m . 2>/dev/null) &&',
    'cleanup_now=$(date +%s) && [ "$((cleanup_now - cleanup_mtime))" -gt 120 ] 2>/dev/null &&',
    'rm -f .mkdir-owner 2>/dev/null); then rmdir "$cleanup_claim" 2>/dev/null || true; fi;',
    'done; fi;'
  ].join(' ')
}

function posixExclusiveMkdir(escapedDirectory: string): string {
  // uutils 0.2.2 mkdir can report success after losing an EEXIST race.
  return `mkdir ${escapedDirectory} 2>/dev/null && (set -C; : > ${escapedDirectory}/.mkdir-owner) 2>/dev/null`
}

function posixCurrentBootIdentityAssignment(
  host: RemoteHostPlatform,
  variableName: string
): string {
  if (host.os === 'darwin') {
    return `${variableName}=$(sysctl -n kern.boottime 2>/dev/null | sed -n 's/^.*{ sec = \\([0-9][0-9]*\\),.*$/darwin:\\1/p');`
  }
  return [
    `${variableName}=;`,
    'kernel_boot_id=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null) || kernel_boot_id=;',
    `pid1_start_ticks=$(sed 's/^.*) //' /proc/1/stat 2>/dev/null | awk '{ print $20 }') || pid1_start_ticks=;`,
    `if [ -n "$kernel_boot_id" ] && [ -n "$pid1_start_ticks" ]; then ${variableName}="linux:$kernel_boot_id:$pid1_start_ticks"; fi;`
  ].join(' ')
}

function posixReadBootIdentity(lockDir: string, variableName: string): string {
  const markerPath = quotePosixShell(`${lockDir}/${INSTALL_LOCK_BOOT_ID_NAME}`)
  return [
    `${variableName}=$(head -c 128 ${markerPath} 2>/dev/null | tr -d '\\r\\n') || ${variableName}=;`,
    `if ! printf '%s\\n' "$${variableName}" | grep -Eq '^(linux:[0-9a-fA-F-]{1,64}:[0-9]{1,32}|darwin:[0-9]{1,32})$'; then ${variableName}=; fi;`
  ].join(' ')
}

function posixWriteBootIdentity(lockDir: string, variableName: string): string {
  const markerPath = quotePosixShell(`${lockDir}/${INSTALL_LOCK_BOOT_ID_NAME}`)
  const markerTempPrefix = quotePosixShell(`${lockDir}/${INSTALL_LOCK_BOOT_ID_NAME}.tmp`)
  return [
    `if [ -n "$${variableName}" ]; then`,
    `boot_marker_tmp=${markerTempPrefix}.$$;`,
    `if printf '%s\\n' "$${variableName}" > "$boot_marker_tmp" 2>/dev/null; then mv "$boot_marker_tmp" ${markerPath} 2>/dev/null || rm -f "$boot_marker_tmp"; else rm -f "$boot_marker_tmp"; fi;`,
    'fi;'
  ].join(' ')
}

function posixLockAgeSecondsAssignment(lockDir: string): string {
  return `${posixLockMtimeSecondsAssignment(lockDir, 'mtime')} && now=$(date +%s) && age=$((now - mtime))`
}

function posixLockIdentityAssignment(_lockDir: string, variableName: string): string {
  return `${variableName}=$(lock_identity)`
}

function posixLockMtimeSecondsAssignment(lockDir: string, variableName: string): string {
  const escapedLockDir = quotePosixShell(lockDir)
  return `${variableName}=$(stat -c %Y ${escapedLockDir} 2>/dev/null || stat -f %m ${escapedLockDir} 2>/dev/null)`
}

function posixWriteOwner(lockDir: string, owner?: InstallLockOwnerFile): string[] {
  if (!owner) {
    return []
  }
  const ownerPath = `${lockDir.replace(/\/+$/u, '')}/${owner.fileName}`
  return [`printf %s ${quotePosixShell(owner.token)} > ${quotePosixShell(ownerPath)};`]
}
