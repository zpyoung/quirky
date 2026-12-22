import { describe, expect, it } from 'vitest'
import {
  QUIRKYD_MIGRATION_MANIFEST_VERSION,
  normalizeQuirkydMigrationImportReceipts,
  parseQuirkydMigrationManifest
} from './quirkyd-migration-manifest-validation'
import {
  QUIRKYD_MIGRATION_SOURCE_KIND_UNKNOWN,
  quirkydMigrationManifestSourceKind,
  requiredQuirkydMigrationSourceCapability
} from './quirkyd-migration-source-kind'

const SSH_SOURCE = { sshTargetId: 'ssh-1', sshTargetGeneration: 2, targetLabel: 'Prod' }

/** Exactly what a desktop that predates `source.kind` sends. */
function manifestWithSource(source: unknown) {
  return {
    version: QUIRKYD_MIGRATION_MANIFEST_VERSION,
    migrationId: 'migration-kind',
    createdAt: '2026-10-01T00:00:00.000Z',
    source,
    payload: {
      repositories: [],
      projectGroups: [],
      folderWorkspaces: []
    },
    manifestSha256: 'a'.repeat(64)
  }
}

describe('quirkyd migration source kind', () => {
  it('reads an absent kind as the relay-era SSH source, which needs no extra capability', () => {
    expect(quirkydMigrationManifestSourceKind(SSH_SOURCE)).toBe('ssh-relay')
    expect(quirkydMigrationManifestSourceKind({ ...SSH_SOURCE, kind: undefined })).toBe('ssh-relay')
    expect(requiredQuirkydMigrationSourceCapability(SSH_SOURCE)).toBeNull()
  })

  it.each(['ssh-relay', 'toString', 'wsl', 7, null])('refuses unregistered kind %j', (kind) => {
    expect(() => quirkydMigrationManifestSourceKind({ kind })).toThrow(
      QUIRKYD_MIGRATION_SOURCE_KIND_UNKNOWN
    )
  })
})

describe('quirkyd migration manifest source on the destination', () => {
  it('accepts an older desktop manifest and its receipt unchanged', () => {
    expect(parseQuirkydMigrationManifest(manifestWithSource(SSH_SOURCE)).source).toEqual(SSH_SOURCE)
    const receipt = {
      version: QUIRKYD_MIGRATION_MANIFEST_VERSION,
      migrationId: 'migration-kind',
      manifestSha256: 'a'.repeat(64),
      source: SSH_SOURCE,
      importedAt: '2026-10-01T00:00:00.000Z',
      repositoryIds: [],
      projectGroupIds: [],
      folderWorkspaceIds: []
    }
    expect(normalizeQuirkydMigrationImportReceipts([receipt])).toEqual([receipt])
  })
})
