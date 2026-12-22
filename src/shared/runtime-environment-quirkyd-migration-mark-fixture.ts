import {
  readCurrentRuntimeEnvironmentSidecarEntry,
  writeRuntimeEnvironmentSidecarEntry
} from './runtime-environment-sidecar'
import { resolveEnvironmentFromStore } from './runtime-environment-store'
import { readPersistedEnvironmentStore } from './runtime-environment-store-file'

/** Marks a managed server as an earlier build did when it moved projects onto it. */
export function seedQuirkydMigrationMark(
  userDataPath: string,
  environmentId: string,
  quirkydMigratedAt: string
): void {
  const store = readPersistedEnvironmentStore(userDataPath)
  const persisted = resolveEnvironmentFromStore(store, environmentId)
  const entry = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, persisted)
  if (!entry) {
    throw new Error('Seed a managed server first.')
  }
  const { binding: _binding, ...state } = entry
  writeRuntimeEnvironmentSidecarEntry(userDataPath, store.environments, persisted, {
    ...state,
    quirkydMigratedAt
  })
}
