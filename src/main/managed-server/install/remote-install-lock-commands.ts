import { posix as path } from 'node:path'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { powerShellCommand } from '../../ssh/ssh-remote-powershell'
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/powershell-native-argument'
import { isWindowsRemoteHost, type RemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import * as exitedOwnerSteal from './remote-install-lock-exited-owner'
import { POSIX_NO_SUCH_PROCESS_CASE } from './quirkyd-remote-host-support'

const INSTALL_LOCK_BOOT_ID_NAME = '.boot-id'
const POSIX_BOOT_ID = '^(linux:[0-9a-fA-F-]{1,64}:[0-9]{1,32}|darwin:[0-9]{1,32})$'

export function acquireInstallLockParentCommand(
  host: RemoteHostPlatform,
  remoteRelayDir: string
): string {
  if (!isWindowsRemoteHost(host)) {
    return `mkdir -p ${quotePosixShell(remoteRelayDir)}`
  }
  return powerShellCommand(
    `$null = New-Item -ItemType Directory -Force -Path ${powerShellLiteral(remoteRelayDir)}`
  )
}

/** A file the holder writes inside the lock in the same command that creates it. */
export type InstallLockOwnerFile = { fileName: string; token: string }

export function tryCreateInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  owner?: InstallLockOwnerFile
): string {
  if (!isWindowsRemoteHost(host)) {
    const lock = quotePosixShell(lockDir)
    const parked = `${lock}.tombstone.*`
    return [
      `takeover_parked() { for parked in ${parked}; do [ ! -e "$parked" ] && [ ! -L "$parked" ] || return 0; done; return 1; };`,
      `if ! takeover_parked && mkdir ${lock} 2>/dev/null; then`,
      `if takeover_parked; then rmdir ${lock} 2>/dev/null; echo BUSY; else`,
      ...(owner
        ? [
            `if ! ${posixWriteOwner(lock, owner)}; then rmdir ${lock} 2>/dev/null; echo BUSY; exit 0; fi;`
          ]
        : []),
      posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
      posixWriteBootIdentity(lockDir, 'current_boot_id'),
      'echo OK; fi;',
      'else echo BUSY; fi'
    ].join(' ')
  }
  // Why: old Quirky clients recognize only a directory at `.install-lock`, while
  // concurrent New-Item calls can both report success in PowerShell 5.1. Keep
  // that directory marker and arbitrate ownership with an atomic child file.
  return powerShellCommand(
    [
      `$lock = ${powerShellLiteral(lockDir)}`,
      '$stream = $null',
      'try {',
      "if (Test-Path -LiteralPath $lock) { 'BUSY' } else {",
      '$null = New-Item -ItemType Directory -Path $lock -ErrorAction Stop',
      "$owner = Join-Path $lock '.owner'",
      '$stream = [System.IO.File]::Open($owner, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)',
      ...windowsCurrentBootIdentityStatements('$currentBootId'),
      windowsWriteBootIdentityStatement('$lock', '$currentBootId'),
      ...(owner ? [windowsWriteOwner(owner).replace(/; $/u, '')] : []),
      "'OK'",
      '}',
      `} catch { 'BUSY' } finally { if ($null -ne $stream) { $stream.Dispose() } }`
    ].join('; ')
  )
}

export function probeInstallLockExistsCommand(host: RemoteHostPlatform, lockPath: string): string {
  if (!isWindowsRemoteHost(host)) {
    return `test -e ${quotePosixShell(lockPath)} && echo LOCKED || echo OPEN`
  }
  // Why: one prerelease briefly wrote file locks; accept both shapes so those
  // hosts remain recoverable after upgrading to directory-plus-owner locks.
  return powerShellCommand(
    `if (Test-Path -LiteralPath ${powerShellLiteral(lockPath)}) { 'LOCKED' } else { 'OPEN' }`
  )
}

export function lockAgeSecondsCommand(host: RemoteHostPlatform, lockDir: string): string {
  if (!isWindowsRemoteHost(host)) {
    return `${posixLockAgeSecondsAssignment(lockDir)} && echo "$age" || echo`
  }
  return powerShellCommand(
    [
      `$item = Get-Item -LiteralPath ${powerShellLiteral(lockDir)} -ErrorAction Stop`,
      '$mtime = ([DateTimeOffset]$item.LastWriteTimeUtc).ToUnixTimeSeconds()',
      '$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()',
      'Write-Output ($now - $mtime)'
    ].join('; ')
  )
}

/**
 * Backdates a lock its holder is leaving behind on purpose, so stale-takeover recovery need not
 * wait out the window that only protects a holder still working.
 */
export function orphanInstallLockCommand(host: RemoteHostPlatform, lockDir: string): string {
  if (!isWindowsRemoteHost(host)) {
    return `touch -m -t 200001010000 ${quotePosixShell(lockDir)}`
  }
  return powerShellCommand(
    `(Get-Item -LiteralPath ${powerShellLiteral(lockDir)} -ErrorAction Stop).LastWriteTimeUtc = ` +
      '[DateTime]::SpecifyKind([DateTime]::new(2000, 1, 1), [DateTimeKind]::Utc)'
  )
}

/** A takeover writes the new holder's owner file too, so the holder it replaced can tell. */
export function tryStealInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  if (!isWindowsRemoteHost(host)) {
    return posixStealInstallLockCommand(host, lockDir, staleAfterSeconds, owner, exitedOwner)
  }
  return windowsStealInstallLockCommand(lockDir, staleAfterSeconds, owner, exitedOwner)
}

function posixStealInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  const escapedLockDir = quotePosixShell(lockDir)
  const escapedStealLockPrefix = quotePosixShell(`${lockDir}.steal`)
  const lockParent = quotePosixShell(path.dirname(lockDir))
  const lockLeaf = quotePosixShell(path.basename(lockDir))
  const canSteal = exitedOwner?.token
    ? '[ "$current_exited" = 1 ]'
    : `{ [ "\${current_age:-0}" -gt ${staleAfterSeconds} ] 2>/dev/null || [ "$current_rebooted" = 1 ]; }`
  const canTry = exitedOwner?.token
    ? '[ "$exited" = 1 ]'
    : `{ [ "\${age:-0}" -gt ${staleAfterSeconds} ] 2>/dev/null || [ "$rebooted" = 1 ]; }`
  return [
    `if [ ! -d ${escapedLockDir} ] || [ -L ${escapedLockDir} ]; then echo BUSY; exit 0; fi;`,
    posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
    posixReadBootIdentity(escapedLockDir, 'recorded_boot_id'),
    'rebooted=0;',
    'if [ -n "$recorded_boot_id" ] && [ -n "$current_boot_id" ] && [ "$recorded_boot_id" != "$current_boot_id" ]; then rebooted=1; fi;',
    `${posixLockIdentityAssignment(lockDir, 'lock_key')} && mtime=\${lock_key%%:*} && now=$(date +%s) && age=$((now - mtime)) || age=0;`,
    exitedOwnerSteal.posixCheck(lockDir, exitedOwner, 'age', 'exited'),
    `if [ -n "$lock_key" ] && ${canTry}; then`,
    `steal_root=${escapedStealLockPrefix};`,
    'steal_generation=0;',
    'steal="$steal_root.$steal_generation";',
    'owns_steal=0;',
    'lock_tombstone=;',
    'published_lock=0;',
    'steal_owner="$$ $current_boot_id";',
    'while [ "$owns_steal" != 1 ]; do',
    'if mkdir "$steal" 2>/dev/null; then',
    // A successor can retire an empty claim before its creator resumes.
    'owner_record="$steal/pid.$$";',
    'if (set -C; printf "%s\\n" "$steal_owner" > "$owner_record") 2>/dev/null; then',
    'if ln "$owner_record" "$steal/pid" 2>/dev/null && [ -f "$steal/pid" ] && [ ! -L "$steal/pid" ] && [ "$(cat "$steal/pid" 2>/dev/null)" = "$steal_owner" ]; then owns_steal=1; fi;',
    'rm -f "$owner_record" 2>/dev/null; fi; break; fi;',
    '[ -d "$steal" ] && [ ! -L "$steal" ] || break;',
    'observed_owner=;',
    'if [ -e "$steal/pid" ] || [ -L "$steal/pid" ]; then',
    '[ -f "$steal/pid" ] && [ ! -L "$steal/pid" ] || break;',
    'observed_owner=$(cat "$steal/pid" 2>/dev/null) || break; fi;',
    'if [ "$observed_owner" != retired ]; then',
    `steal_mtime=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_now=$(date +%s) && steal_age=$((steal_now - steal_mtime)) || break;`,
    'if [ "${steal_age:-0}" -le 120 ] 2>/dev/null; then break; fi;',
    'if [ ! -e "$steal/pid" ] && [ ! -L "$steal/pid" ]; then',
    'retirement="$steal/retired.$$";',
    'if ! (set -C; printf "%s\\n" retired > "$retirement") 2>/dev/null; then break; fi;',
    'ln "$retirement" "$steal/pid" 2>/dev/null; linked=$?; rm -f "$retirement";',
    '[ "$linked" = 0 ] && [ "$(cat "$steal/pid" 2>/dev/null)" = retired ] || break;',
    'else',
    'observed_pid=${observed_owner%% *}; observed_boot=${observed_owner#* };',
    'case "$observed_pid" in ""|0|*[!0-9]*) break;; esac;',
    'case "$observed_owner" in *" "*) ;; *) break;; esac;',
    'if [ -n "$observed_boot" ]; then',
    `printf '%s\\n' "$observed_boot" | grep -Eq '${POSIX_BOOT_ID}' || break;`,
    '[ -n "$current_boot_id" ] || break; fi;',
    'if [ -z "$observed_boot" ] || [ "$observed_boot" = "$current_boot_id" ]; then',
    'probe_error=$(LC_ALL=C kill -0 "$observed_pid" 2>&1) && break;',
    `case "$probe_error" in ${POSIX_NO_SUCH_PROCESS_CASE}) ;; *) break;; esac;`,
    'fi; fi; fi;',
    'steal_generation=$((steal_generation + 1));',
    'steal="$steal_root.$steal_generation";',
    'done;',
    'if [ "$owns_steal" = 1 ]; then',
    'held_mutation=; finish_steal() {',
    'if [ -n "$lock_tombstone" ]; then',
    'if [ "$published_lock" != 1 ] && [ -e "$old_lock" ]; then',
    // Pass the parent, not the lock path: mv must not nest the old lock inside a successor.
    `mv -n "$old_lock" ${lockParent} 2>/dev/null || true; fi;`,
    'if [ "$published_lock" = 1 ] || [ ! -e "$old_lock" ]; then rm -rf "$lock_tombstone" 2>/dev/null; fi; fi;',
    exitedOwnerSteal.posixRelease(exitedOwner),
    'if [ "$(cat "$steal/pid" 2>/dev/null)" = "$steal_owner" ]; then',
    // Why: only a published fresh lock makes it safe to open gaps in the claim sequence.
    'if [ "$published_lock" = 1 ]; then',
    'retired=$steal_generation; while [ "$retired" -gt 0 ]; do retired=$((retired - 1)); rm -rf "$steal_root.$retired" 2>/dev/null || true; done;',
    'fi; rm -rf "$steal" 2>/dev/null || true; fi; }; trap finish_steal EXIT;',
    `${posixLockIdentityAssignment(lockDir, 'current_key')} && current_mtime=\${current_key%%:*} && current_now=$(date +%s) && current_age=$((current_now - current_mtime)) || current_age=0;`,
    posixReadBootIdentity(escapedLockDir, 'current_recorded_boot_id'),
    'current_rebooted=0;',
    'if [ -n "$current_recorded_boot_id" ] && [ -n "$current_boot_id" ] && [ "$current_recorded_boot_id" != "$current_boot_id" ]; then current_rebooted=1; fi;',
    exitedOwnerSteal.posixCheck(lockDir, exitedOwner, 'current_age', 'current_exited'),
    `if [ "$current_key" = "$lock_key" ] && ${canSteal}; then`,
    exitedOwnerSteal.posixMutationAdmission(lockDir, exitedOwner, posixLockIdentityAssignment),
    `if [ "$mutation_admitted" = 1 ] && lock_tombstone=$(mktemp -d ${escapedLockDir}.tombstone.XXXXXXXX); then`,
    `old_lock="$lock_tombstone/"${lockLeaf}; new_lock="$lock_tombstone/new/"${lockLeaf};`,
    // Prepare ownership before moving the original; a write failure leaves it untouched.
    'if mkdir "$lock_tombstone/new" && mkdir "$new_lock" &&',
    `{ [ -z "$current_boot_id" ] || printf '%s\\n' "$current_boot_id" > "$new_lock/${INSTALL_LOCK_BOOT_ID_NAME}"; } &&`,
    ...(owner ? [`${posixWriteOwner('"$new_lock"', owner)} &&`] : []),
    '[ "$(cat "$steal/pid" 2>/dev/null)" = "$steal_owner" ] &&',
    `${posixLockIdentityAssignment(lockDir, 'again_key')} && [ "$again_key" = "$lock_key" ] &&`,
    `mv ${escapedLockDir} "$old_lock" 2>/dev/null &&`,
    // No successful reply unless this command moved the exact directory it inspected.
    '[ -d "$old_lock" ] && [ ! -L "$old_lock" ] &&',
    `${posixLockIdentityAssignment('"$old_lock"', 'moved_key', true)} && [ "$moved_key" = "$lock_key" ] &&`,
    ...(exitedOwner?.token
      ? [
          `[ "$(cat "$old_lock"/${quotePosixShell(exitedOwner.fileName)} 2>/dev/null)" = ${quotePosixShell(exitedOwner.token)} ] &&`
        ]
      : [
          `{ ${posixReadBootIdentity('"$old_lock"', 'moved_boot_id')} [ "$moved_boot_id" = "$current_recorded_boot_id" ]; } &&`
        ]),
    '[ "$(cat "$steal/pid" 2>/dev/null)" = "$steal_owner" ] &&',
    `${posixLockIdentityAssignment('"$new_lock"', 'new_key', true)} &&`,
    `mv -n "$new_lock" ${lockParent} 2>/dev/null && [ ! -e "$new_lock" ] &&`,
    `${posixLockIdentityAssignment(lockDir, 'published_key')} && [ "$published_key" = "$new_key" ]`,
    ...(owner
      ? [
          `&& [ "$(cat ${escapedLockDir}/${quotePosixShell(owner.fileName)} 2>/dev/null)" = ${quotePosixShell(owner.token)} ]`
        ]
      : []),
    '; then',
    'published_lock=1;',
    'if [ "$current_exited" = 1 ]; then echo EXITED_OWNER_OK; elif [ "$current_rebooted" = 1 ]; then echo REBOOT_OK; else echo OK; fi;',
    'exit 0; fi; fi; fi; fi; fi; echo BUSY'
  ].join(' ')
}

function windowsStealInstallLockCommand(
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  return powerShellCommand(
    [
      `$lock = ${powerShellLiteral(lockDir)}`,
      'try {',
      ...windowsCurrentBootIdentityStatements('$currentBootId'),
      ...windowsReadBootIdentityStatements('$lock', '$recordedBootId'),
      '$rebooted = (-not [string]::IsNullOrWhiteSpace($recordedBootId)) -and (-not [string]::IsNullOrWhiteSpace($currentBootId)) -and ($recordedBootId -cne $currentBootId)',
      '$item = Get-Item -LiteralPath $lock -ErrorAction Stop',
      '$mtime = ([DateTimeOffset]$item.LastWriteTimeUtc).ToUnixTimeSeconds()',
      '$lockIdentity = "${mtime}:$($item.CreationTimeUtc.Ticks)"',
      '$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()',
      exitedOwnerSteal.windowsCheck(exitedOwner, '($now - $mtime)', '$exited'),
      `if ((($now - $mtime) -le ${staleAfterSeconds}) -and (-not $rebooted) -and (-not $exited)) { 'BUSY' } else {`,
      '$stealRoot = "$lock.steal"',
      '$stealGeneration = 0',
      '$steal = "$stealRoot.$stealGeneration"',
      '$ownsSteal = $false',
      '$lockTombstone = $null',
      'try {',
      'while (-not $ownsSteal) {',
      'try {',
      '$stealStream = [System.IO.File]::Open($steal, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)',
      '$stealStream.Dispose()',
      '$ownsSteal = $true',
      'break',
      '} catch {',
      'try {',
      '$stealItem = Get-Item -LiteralPath $steal -ErrorAction Stop',
      '$stealMtime = ([DateTimeOffset]$stealItem.LastWriteTimeUtc).ToUnixTimeSeconds()',
      '$stealAge = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $stealMtime',
      'if ($stealAge -le 120) { break }',
      '$stealGeneration++',
      '$steal = "$stealRoot.$stealGeneration"',
      '} catch { break }',
      '}',
      '}',
      "if (-not $ownsSteal) { 'BUSY' } else {",
      '$current = Get-Item -LiteralPath $lock -ErrorAction Stop',
      '$currentMtime = ([DateTimeOffset]$current.LastWriteTimeUtc).ToUnixTimeSeconds()',
      '$currentIdentity = "${currentMtime}:$($current.CreationTimeUtc.Ticks)"',
      '$currentNow = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()',
      ...windowsReadBootIdentityStatements('$lock', '$currentRecordedBootId'),
      '$currentRebooted = (-not [string]::IsNullOrWhiteSpace($currentRecordedBootId)) -and (-not [string]::IsNullOrWhiteSpace($currentBootId)) -and ($currentRecordedBootId -cne $currentBootId)',
      ...exitedOwnerSteal.windowsClaimCheck(exitedOwner),
      `if (($currentIdentity -eq $lockIdentity) -and ((($currentNow - $currentMtime) -gt ${staleAfterSeconds}) -or $currentRebooted -or $currentExited)) {`,
      '$lockTombstone = "$lock.tombstone.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"',
      'Move-Item -LiteralPath $lock -Destination $lockTombstone -ErrorAction Stop',
      '$successorStream = $null',
      `try { $null = New-Item -ItemType Directory -Path $lock -ErrorAction Stop; $successorOwner = Join-Path $lock '.owner'; $successorStream = [System.IO.File]::Open($successorOwner, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None); ${windowsWriteBootIdentityStatement('$lock', '$currentBootId')}; ${windowsWriteOwner(owner)}if ($currentRebooted) { 'REBOOT_OK' } elseif ($currentExited) { 'EXITED_OWNER_OK' } else { 'OK' } } catch { 'BUSY' } finally { if ($null -ne $successorStream) { $successorStream.Dispose() } }`,
      "} else { 'BUSY' }",
      '}',
      "} catch { 'BUSY' } finally {",
      'if ($ownsSteal) {',
      '$stealParent = Split-Path -Parent $stealRoot',
      '$stealLeaf = Split-Path -Leaf $stealRoot',
      'Get-ChildItem -LiteralPath $stealParent -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name.StartsWith($stealLeaf + ".", [StringComparison]::Ordinal) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue',
      '}',
      'if ($null -ne $lockTombstone) { Remove-Item -LiteralPath $lockTombstone -Recurse -Force -ErrorAction SilentlyContinue }',
      ...exitedOwnerSteal.windowsRelease(exitedOwner),
      '}',
      '}',
      "} catch { 'BUSY' }"
    ].join('; ')
  )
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

function posixReadBootIdentity(quotedLockDir: string, variableName: string): string {
  const markerPath = `${quotedLockDir}/${INSTALL_LOCK_BOOT_ID_NAME}`
  return [
    `${variableName}=$(head -c 128 ${markerPath} 2>/dev/null | tr -d '\\r\\n') || ${variableName}=;`,
    `if ! printf '%s\\n' "$${variableName}" | grep -Eq '${POSIX_BOOT_ID}'; then ${variableName}=; fi;`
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

function windowsCurrentBootIdentityStatements(variableName: string): string[] {
  return [
    `${variableName} = $null`,
    'try {',
    '$operatingSystem = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop',
    '$bootTicks = ([DateTime]$operatingSystem.LastBootUpTime).ToUniversalTime().Ticks',
    `${variableName} = "win32:$bootTicks"`,
    '} catch {}'
  ]
}

function windowsReadBootIdentityStatements(lockVariable: string, valueVariable: string): string[] {
  return [
    `${valueVariable} = $null`,
    'try {',
    `$bootMarker = Join-Path ${lockVariable} '${INSTALL_LOCK_BOOT_ID_NAME}'`,
    '$bootMarkerItem = Get-Item -LiteralPath $bootMarker -ErrorAction Stop',
    `if ($bootMarkerItem.Length -le 128) { ${valueVariable} = [System.IO.File]::ReadAllText($bootMarker).Trim() }`,
    `if (${valueVariable} -notmatch '^win32:[0-9]{1,32}$') { ${valueVariable} = $null }`,
    '} catch {}'
  ]
}

function windowsWriteBootIdentityStatement(lockVariable: string, valueVariable: string): string {
  return [
    `if (-not [string]::IsNullOrWhiteSpace(${valueVariable})) {`,
    `$bootMarkerPath = Join-Path ${lockVariable} '${INSTALL_LOCK_BOOT_ID_NAME}'`,
    '$bootMarkerTemp = "$bootMarkerPath.tmp.$PID.$([Guid]::NewGuid().ToString(\'N\'))"',
    'try { [System.IO.File]::WriteAllText($bootMarkerTemp, ' +
      `${valueVariable}); [System.IO.File]::Move($bootMarkerTemp, $bootMarkerPath) } catch {} finally { Remove-Item -LiteralPath $bootMarkerTemp -Force -ErrorAction SilentlyContinue }`,
    '}'
  ].join('; ')
}

function posixLockAgeSecondsAssignment(lockDir: string): string {
  return `${posixLockMtimeSecondsAssignment(lockDir, 'mtime')} && now=$(date +%s) && age=$((now - mtime))`
}

function posixLockIdentityAssignment(
  lockDir: string,
  variableName: string,
  alreadyQuoted = false
): string {
  const escapedLockDir = alreadyQuoted ? lockDir : quotePosixShell(lockDir)
  return `${variableName}=$(stat -c %Y:%d:%i ${escapedLockDir} 2>/dev/null || stat -f %m:%d:%i ${escapedLockDir} 2>/dev/null)`
}

function posixLockMtimeSecondsAssignment(lockDir: string, variableName: string): string {
  const escapedLockDir = quotePosixShell(lockDir)
  return `${variableName}=$(stat -c %Y ${escapedLockDir} 2>/dev/null || stat -f %m ${escapedLockDir} 2>/dev/null)`
}

function posixWriteOwner(lock: string, owner: InstallLockOwnerFile): string {
  return `printf %s ${quotePosixShell(owner.token)} > ${lock}/${quotePosixShell(owner.fileName)}`
}

function windowsWriteOwner(owner?: InstallLockOwnerFile): string {
  return owner
    ? `[System.IO.File]::WriteAllText((Join-Path $lock ${powerShellLiteral(owner.fileName)}), ${powerShellLiteral(owner.token)}); `
    : ''
}
