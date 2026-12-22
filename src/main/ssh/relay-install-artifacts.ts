/**
 * What a relay-era (≤1.4.224) install directory on a host contains. Quirky no longer builds or
 * deploys the relay; the host census reads these names to classify the directories and
 * daemons older versions left behind. Delete with the census.
 */
import { QUIRKYD_WINDOWS_PROCESS_TREE_FILENAME } from '../../shared/quirkyd-artifacts'
import { OPENCODE_SQLITE_READER_FILENAME } from '../../shared/remote-bundle-artifacts'

type RelayArtifact = {
  filename: string
  /** Only Windows relays shipped it. */
  windowsOnly?: boolean
  /** Present only when the build could produce it, so an install never required it. */
  optional?: boolean
}

const RELAY_ARTIFACTS: readonly RelayArtifact[] = [
  { filename: 'relay.js' },
  { filename: 'relay-watcher.js' },
  { filename: 'relay-ai-vault-service.js' },
  { filename: OPENCODE_SQLITE_READER_FILENAME },
  { filename: 'managed-hook-runtime.js' },
  { filename: 'wsl-transcript-fs-process-entry.js' },
  { filename: 'node-pty-1.1.0-console-list-agent-patch.cjs', windowsOnly: true },
  { filename: 'node-pty-1.1.0-windows-pty-teardown-patch.cjs', windowsOnly: true },
  { filename: 'node-pty-1.1.0-master-cloexec-patch.cjs' },
  { filename: QUIRKYD_WINDOWS_PROCESS_TREE_FILENAME, windowsOnly: true, optional: true }
]

export const RELAY_VERSION_FILENAME = '.version'

/** Written last by the installer; its absence means a torn install. */
export const RELAY_INSTALL_COMPLETE_FILENAME = '.install-complete'

/** Artifacts every complete relay install has. */
export function relayArtifactFilenames(isWindows: boolean): string[] {
  return RELAY_ARTIFACTS.filter(
    (artifact) => !artifact.optional && (!artifact.windowsOnly || isWindows)
  ).map((artifact) => artifact.filename)
}
