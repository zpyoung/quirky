import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  quirkydMigrationCutoverJournalDirectory,
  type QuirkydMigrationSourceCutover
} from './quirkyd-migration-cutover-journal'

/** A journal as an earlier build wrote it, with fields this build ignores. */
export function quirkydMigrationCutoverFixture(
  migrationId = 'migration-1',
  sshTargetId = 'ssh-1',
  binding: { environmentId?: string; repositoryIds?: string[]; folderWorkspaceIds?: string[] } = {}
): QuirkydMigrationSourceCutover & Record<string, unknown> {
  const rows = (ids: string[] = []) => ids.map((id) => ({ id }))
  return {
    version: 1,
    migrationId,
    phase: 'source-fenced',
    startedAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    destinationEnvironmentId: binding.environmentId ?? 'env-1',
    destinationName: 'Managed',
    sshTargetId,
    sshTargetGeneration: 2,
    manifestSha256: 'a'.repeat(64),
    provenPtyIds: [],
    manifest: {
      payload: {
        repositories: rows(binding.repositoryIds),
        folderWorkspaces: rows(binding.folderWorkspaceIds)
      }
    }
  }
}

export function seedQuirkydMigrationJournal(
  userDataPath: string,
  cutover: QuirkydMigrationSourceCutover
): void {
  const directory = quirkydMigrationCutoverJournalDirectory(userDataPath)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${cutover.migrationId}.json`), JSON.stringify(cutover))
}
