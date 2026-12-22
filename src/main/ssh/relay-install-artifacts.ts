/**
 * What a relay-era (≤1.4.224) install directory on a host contains. Quirky no longer builds or
 * deploys the relay; the host census reads these names to classify the directories and
 * daemons older versions left behind. Delete with the census.
 */
import { OPENCODE_SQLITE_READER_FILENAME } from '../../shared/remote-bundle-artifacts'

type RelayArtifact = {
  filename: string
}

const RELAY_ARTIFACTS: readonly RelayArtifact[] = [
  { filename: 'relay.js' },
  { filename: 'relay-watcher.js' },
  { filename: 'relay-ai-vault-service.js' },
  { filename: OPENCODE_SQLITE_READER_FILENAME },
  { filename: 'managed-hook-runtime.js' },
  { filename: 'wsl-transcript-fs-process-entry.js' },
  { filename: 'node-pty-1.1.0-master-cloexec-patch.cjs' }
]

export const RELAY_VERSION_FILENAME = '.version'

/** Written last by the installer; its absence means a torn install. */
export const RELAY_INSTALL_COMPLETE_FILENAME = '.install-complete'

/** Artifacts every complete relay install has. */
export function relayArtifactFilenames(): string[] {
  return RELAY_ARTIFACTS.map((artifact) => artifact.filename)
}
