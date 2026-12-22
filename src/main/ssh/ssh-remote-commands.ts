import {
  remoteInstallListingRegexSource,
  type RemoteInstallModel
} from '../managed-server/install/remote-install-model'
import { quotePosixShell } from '../../shared/shell-argument-quoting'

export function readRemoteHomeCommand(): string {
  return 'echo $HOME'
}

export function removeRemoteFileCommand(remotePath: string): string {
  return `rm -f ${quotePosixShell(remotePath)} 2>/dev/null; true`
}

export function removeRemoteTreeCommand(remotePath: string): string {
  return `rm -rf ${quotePosixShell(remotePath)}`
}

export function moveRemoteTreeCommand(sourcePath: string, destinationPath: string): string {
  return `mv ${quotePosixShell(sourcePath)} ${quotePosixShell(destinationPath)} 2>&1 && echo MOVED || echo BUSY`
}

// A concurrent installer may already have recreated the original directory.
export function restoreRemoteTreeCommand(source: string, destination: string): string {
  return `if [ ! -e ${quotePosixShell(destination)} ] && [ ! -L ${quotePosixShell(destination)} ]; then mv ${quotePosixShell(source)} ${quotePosixShell(destination)} && echo MOVED; else echo BUSY; fi`
}

export function writeRemoteEmptyFileCommand(remotePath: string): string {
  return `touch ${quotePosixShell(remotePath)}`
}

/**
 * An install is complete when its directory exists and every named artifact is a regular
 * file inside it. A partial install must read as MISSING, so the caller passes the whole list.
 */
export function probeRemoteInstallCompleteCommand(
  remoteInstallDir: string,
  requiredFilenames: readonly string[]
): string {
  // Why relative to the dir: repeating a long slot path per artifact pushed the probe past the
  // exec-size budget gateways enforce (#30491). The subshell keeps the cd from leaking.
  const fileTests = requiredFilenames
    .map((filename) => `&& test -f ${quotePosixShell(filename)} `)
    .join('')
  return `(cd ${quotePosixShell(remoteInstallDir)} 2>/dev/null ${fileTests}) && echo OK || echo MISSING`
}

export const MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES = 64

/**
 * List one model's version dirs (and its own tombstones) under `~/.quirky-remote/`.
 *
 * The model scopes BOTH the `find`/`Get-ChildItem` glob and the validating regex. That
 * double filter is the on-the-wire half of the GC ownership rule: an quirkyd GC pass never
 * even receives a relay directory name, so it cannot delete one through a later bug.
 */
export function listRemoteInstallBaseDirsCommand(
  baseDir: string,
  model: RemoteInstallModel
): string {
  const namePattern = remoteInstallListingRegexSource(model)
  const statusPrefix = '__QUIRKY_RELAY_GC_FIND_STATUS__'
  return [
    `base=${quotePosixShell(baseDir)}; [ -d "$base" ] || exit 0;`,
    `{ find "$base" -mindepth 1 -maxdepth 1 -type d -name '${model.dirPrefix}-*' -print; status=$?; printf '\n${statusPrefix}%s\n' "$status"; } |`,
    String.raw`awk 'BEGIN { count=0; status=-1 } /^${statusPrefix}[0-9]+$/ { status=substr($0, ${statusPrefix.length + 1}); next } { name=$0; sub(/^.*\//, "", name); if (name ~ /${namePattern}/ && count < ${MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES}) { entries[count++]=name } } END { if (status != 0) exit 1; for (i=0; i<count; i++) print entries[i] }'`
  ].join(' ')
}

export function probeFileExistsCommand(remotePath: string): string {
  return `test -f ${quotePosixShell(remotePath)} && echo COMPLETE || echo PARTIAL`
}
