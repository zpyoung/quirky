import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import { writeProfileStateBackup } from './profile-state-backup-job'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from './profile-state-database'
import {
  exportProfileStateJson,
  importProfileStateJson,
  readProfileStateRevision,
  validateProfileStateSnapshot
} from './profile-state-documents'
import { exportDivergedProfileState } from './profile-state-divergence-export'
import { readProfileStateDomainsWithRevisionFromDatabase } from './profile-state-domain-reader'
import { writeProfileStateDomains } from './profile-state-domain-writes'
import { hashProfileStatePayload } from './profile-state-document-validation'
import { refreshProfileStateLegacyDocuments } from './profile-state-legacy-document-refresh'
import {
  PROFILE_STATE_PARTS_META_TABLE,
  PROFILE_STATE_PARTS_TABLE
} from './profile-state-parts-authority'
import { withProfileStateWriteTransaction } from './profile-state-write-transaction'

const directoryPaths: string[] = []
const profileId = 'profile-a'
const domain = 'workspaceSession'
const initial =
  '{"tabsByWorktree":{"one":["old"],"two":["keep"],"three":["keep too"]},"activeTabId":"a"}'
const updated =
  '{"tabsByWorktree":{"two":["keep"],"three":["keep too"],"one":["new"]},"activeTabId":"a"}'

afterEach(() => {
  for (const path of directoryPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

function openProfile() {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-profile-parts-'))
  directoryPaths.push(directory)
  const path = join(directory, 'profile-state.sqlite')
  return { db: openProfileStateDatabase(path, profileId).db, path, directory }
}

function saveSession(db: Database.Database, expectedRevision: number, payload: string | null) {
  return writeProfileStateDomains(db, {
    expectedRevision,
    replacements: [{ domain, payload }]
  })
}

function makeHistoricalStaleCopy(db: Database.Database): void {
  const hash = hashProfileStatePayload(initial)
  withProfileStateWriteTransaction(db, () => {
    db.prepare(`UPDATE profile_state_documents SET payload = ?, revision = 1, content_hash = ?
      WHERE domain = ?`).run(initial, hash, domain)
    db.prepare(`UPDATE ${PROFILE_STATE_PARTS_META_TABLE} SET legacy_revision = 1, legacy_hash = ?
      WHERE domain = ?`).run(hash, domain)
  })
}

function legacySession(db: Database.Database) {
  return db
    .prepare('SELECT payload, revision FROM profile_state_documents WHERE domain = ?')
    .get(domain)
}

// Model the prior writer: it has no knowledge of parts or their metadata.
function writeWithOlderBuild(
  db: Database.Database,
  payload: string | null,
  revision: number
): void {
  withProfileStateWriteTransaction(db, () => {
    if (payload === null) {
      db.prepare('DELETE FROM profile_state_documents WHERE domain = ?').run(domain)
    } else {
      db.prepare(`UPDATE profile_state_documents SET payload = ?, content_hash = ?, revision = ?
        WHERE domain = ?`).run(payload, hashProfileStatePayload(payload), revision, domain)
    }
    db.prepare("UPDATE profile_state_meta SET value = ? WHERE key = 'revision'").run(
      String(revision)
    )
  })
}

it('writes only moved or changed entries and leaves exact run rows intact', () => {
  const { db } = openProfile()
  try {
    importProfileStateJson(db, '{"automationRuns":[{"id":"a"},{"id":"b"}]}')
    const runs = db.prepare('SELECT * FROM profile_state_automation_runs ORDER BY ordinal').all()
    saveSession(db, 1, initial)
    db.exec(`CREATE TEMP TABLE part_updates (key TEXT);
      CREATE TEMP TRIGGER changed_part AFTER UPDATE ON ${PROFILE_STATE_PARTS_TABLE} BEGIN
        INSERT INTO part_updates VALUES (new.part_key);
      END;`)

    expect(saveSession(db, 2, updated)).toEqual({
      changed: true,
      revision: 3,
      changedDomains: [domain]
    })
    expect(db.prepare('SELECT key FROM part_updates').all()).toEqual([
      { key: '["tabsByWorktree","one"]' }
    ])
    expect(
      db.prepare('SELECT * FROM profile_state_automation_runs ORDER BY ordinal').all()
    ).toEqual(runs)
    expect(legacySession(db)).toEqual({ payload: updated, revision: 3 })
    expect(exportProfileStateJson(db)).toContain(`"workspaceSession":${updated}`)
    expect(saveSession(db, 3, updated)).toEqual({ changed: false, revision: 3, changedDomains: [] })
  } finally {
    db.close()
  }
})

it('preserves exact host and authored metadata bytes, including special keys and empty leaves', () => {
  const { db } = openProfile()
  const host =
    '{"ssh:1":{"tabsByWorktree":{"2":[],"10":[{}],"__proto__":{"unknown":true}},"focus":null},"ssh:2":{}}'
  const metadata = '{"__proto__":{"worktreeName":"authored"},"constructor":{"labels":["keep ✓"]}}'
  try {
    writeProfileStateDomains(db, {
      expectedRevision: 0,
      replacements: [
        { domain: 'workspaceSessionsByHostId', payload: host },
        { domain: 'worktreeMetaByIdentity', payload: metadata }
      ]
    })
    expect(exportProfileStateJson(db)).toBe(
      `{"workspaceSessionsByHostId":${host},"worktreeMetaByIdentity":${metadata}}`
    )
    const selected = readProfileStateDomainsWithRevisionFromDatabase(db, [
      'workspaceSessionsByHostId',
      'worktreeMetaByIdentity'
    ])
    expect(selected).toEqual({
      kind: 'values',
      revision: 1,
      values: new Map([
        ['workspaceSessionsByHostId', JSON.parse(host)],
        ['worktreeMetaByIdentity', JSON.parse(metadata)]
      ])
    })
    // Whitespace and duplicate JSON keys are valid here, but cannot be split losslessly.
    const raw = '{ "ssh:1":{}, "ssh:1": {"focus":null} }'
    writeProfileStateDomains(db, {
      expectedRevision: 1,
      replacements: [{ domain: 'workspaceSessionsByHostId', payload: raw }]
    })
    expect(exportProfileStateJson(db)).toBe(
      `{"workspaceSessionsByHostId":${raw},"worktreeMetaByIdentity":${metadata}}`
    )
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS count FROM ${PROFILE_STATE_PARTS_TABLE} WHERE domain = 'workspaceSessionsByHostId'`
        )
        .get()
    ).toEqual({ count: 0 })
  } finally {
    db.close()
  }
})

it('keeps first-write DDL and later split writes in the cross-domain revision transaction', () => {
  const { db } = openProfile()
  const fail = (expectedRevision: number, payload: string) =>
    writeProfileStateDomains(db, {
      expectedRevision,
      replacements: [
        { domain, payload },
        { domain: 'ui', payload: '{}', now: () => -1 }
      ]
    })
  try {
    importProfileStateJson(db, '{"automationRuns":[{"id":"a"}]}')
    expect(() => fail(1, initial)).toThrow('update timestamp is invalid: ui')
    expect(
      db
        .prepare('SELECT name FROM sqlite_schema WHERE name IN (?, ?)')
        .all(PROFILE_STATE_PARTS_TABLE, PROFILE_STATE_PARTS_META_TABLE)
    ).toEqual([])
    expect(readProfileStateRevision(db)).toBe(1)
    saveSession(db, 1, initial)
    expect(() => saveSession(db, 1, updated)).toThrow('expected 1, found 2')
    expect(() => fail(2, updated)).toThrow('update timestamp is invalid: ui')
    expect(readProfileStateRevision(db)).toBe(2)
    expect(exportProfileStateJson(db)).toContain(`"workspaceSession":${initial}`)
    expect(() => saveSession(db, 2, '{bad')).toThrow('invalid JSON')
    expect(legacySession(db)).toEqual({ payload: initial, revision: 2 })
  } finally {
    db.close()
  }
})

it.each([
  { legacy: '{"olderBuild":true}', expected: '{"workspaceSession":{"olderBuild":true}}' },
  { legacy: null, expected: '{}' }
])(
  'accepts a newer old-format write or deletion only from a current copy: $legacy',
  ({ legacy, expected }) => {
    const { db } = openProfile()
    try {
      saveSession(db, 0, initial)
      saveSession(db, 1, updated)
      expect(legacySession(db)).toEqual({ payload: updated, revision: 2 })
      writeWithOlderBuild(db, legacy, 3)
      refreshProfileStateLegacyDocuments(db, 3)
      expect(exportProfileStateJson(db)).toBe(expected)
      saveSession(db, 3, initial)
      expect(legacySession(db)).toEqual({ payload: initial, revision: 4 })
      expect(exportProfileStateJson(db)).toBe(`{"workspaceSession":${initial}}`)
    } finally {
      db.close()
    }
  }
)

it.each(['{"olderBuild":true}', null])(
  'retains both sides if a downgraded writer changes a stale copy: %s',
  (legacy) => {
    const { db, path } = openProfile()
    saveSession(db, 0, initial)
    saveSession(db, 1, updated)
    makeHistoricalStaleCopy(db)
    db.close()

    const reopened = openProfileStateDatabase(path, profileId).db
    try {
      expect(exportProfileStateJson(reopened)).toBe(`{"workspaceSession":${updated}}`)
      writeWithOlderBuild(reopened, legacy, 3)
      expect(() => exportProfileStateJson(reopened)).toThrow(
        'downgrade copy diverged from committed parts'
      )
      expect(() => refreshProfileStateLegacyDocuments(reopened, 3)).toThrow(
        'downgrade copy diverged'
      )
      expect(() => importProfileStateJson(reopened, '{}', { expectedRevision: 3 })).toThrow(
        'downgrade copy diverged'
      )
      expect(readProfileStateRevision(reopened)).toBe(3)
      expect(legacySession(reopened)).toEqual(
        legacy === null ? undefined : { payload: legacy, revision: 3 }
      )
      expect(
        reopened
          .prepare(
            `SELECT payload FROM ${PROFILE_STATE_PARTS_TABLE} WHERE domain = ? AND part_key = ?`
          )
          .get(domain, '["tabsByWorktree","one"]')
      ).toEqual({ payload: '["new"]' })
      const original = readFileSync(path)
      const { path: reportPath, quarantineDirectory } = exportDivergedProfileState(path, profileId)
      expect(JSON.parse(readFileSync(reportPath, 'utf8'))).toMatchObject({
        revision: 3,
        domains: [
          {
            domain,
            lastSharedRevision: 1,
            olderBuild: legacy === null ? null : { revision: 3, payload: legacy },
            committedParts: { revision: 2, payload: updated }
          }
        ]
      })
      expect(statSync(reportPath).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(quarantineDirectory, 'profile-state.db'))).toEqual(original)
      expect(readFileSync(path)).toEqual(original)
      expect(() => exportProfileStateJson(reopened)).toThrow('downgrade copy diverged')
    } finally {
      reopened.close()
    }
  }
)

it.each([
  ['row hash', `UPDATE ${PROFILE_STATE_PARTS_TABLE} SET payload = 'bad'`],
  ['missing parts', `DELETE FROM ${PROFILE_STATE_PARTS_TABLE}`],
  ['future revision', `UPDATE ${PROFILE_STATE_PARTS_META_TABLE} SET revision = 100`],
  [
    'missing tables',
    `DROP TABLE ${PROFILE_STATE_PARTS_TABLE}; DROP TABLE ${PROFILE_STATE_PARTS_META_TABLE}`
  ]
])('fails closed on part corruption (%s) instead of serving an old copy', (_label, sql) => {
  const { db } = openProfile()
  try {
    saveSession(db, 0, initial)
    saveSession(db, 1, updated)
    db.exec(sql)
    expect(() => validateProfileStateSnapshot(db)).toThrow(/profile state document/i)
    expect(readProfileStateDomainsWithRevisionFromDatabase(db, [domain]).kind).toBe('unreadable')
    expect(() => saveSession(db, 2, initial)).toThrow(/profile state document/i)
    expect(readProfileStateRevision(db)).toBe(2)
    expect(legacySession(db)).toEqual({ payload: updated, revision: 2 })
  } finally {
    db.close()
  }
})

it('publishes a self-contained backup with a current downgrade copy without touching the live copy', async () => {
  const { db, path, directory } = openProfile()
  const targetPath = join(directory, 'backup.sqlite')
  try {
    saveSession(db, 0, initial)
    saveSession(db, 1, updated)
    makeHistoricalStaleCopy(db)
    await writeProfileStateBackup({ databasePath: path, profileId, targetPath })
    const backup = openProfileStateDatabaseReadOnly(targetPath, profileId).db
    try {
      expect(backup.pragma('journal_mode', { simple: true })).toBe('delete')
      expect(legacySession(backup)).toEqual({ payload: updated, revision: 2 })
      expect(exportProfileStateJson(backup)).toBe(`{"workspaceSession":${updated}}`)
    } finally {
      backup.close()
    }
    expect(legacySession(db)).toEqual({ payload: initial, revision: 1 })
  } finally {
    db.close()
  }
})
