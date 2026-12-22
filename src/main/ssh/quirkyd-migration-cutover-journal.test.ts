import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodePairingOffer, PAIRING_OFFER_VERSION } from '../../shared/pairing'
import { addManagedQuirkydEnvironment } from '../../shared/runtime-environment-managed-quirkyd-store'
import {
  quirkydMigrationCutoverFixture as cutover,
  seedQuirkydMigrationJournal as seed
} from './quirkyd-migration-cutover-fixture'
import {
  findUnfinishedQuirkydMigration,
  listQuirkydMigrationSourceCutovers,
  quirkydMigrationCutoverJournalDirectory,
  removeQuirkydMigrationJournalsForDestination
} from './quirkyd-migration-cutover-journal'

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirkyd-cutover-journal-'))
})
afterEach(() => rmSync(userDataPath, { recursive: true, force: true }))

function write(id: string, contents: string): void {
  const directory = quirkydMigrationCutoverJournalDirectory(userDataPath)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${id}.json`), contents)
}

function saveServer(id = 'env-1'): void {
  addManagedQuirkydEnvironment(userDataPath, {
    id,
    name: id,
    pairingCode: encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      endpoint: 'ws://127.0.0.1:46768/',
      deviceToken: 'device-token',
      publicKeyB64: 'public-key'
    }),
    quirkydDeployment: {
      sshTargetId: 'ssh-1',
      sshTargetGeneration: 2,
      localPort: 46_768,
      remotePort: 6_768
    }
  })
}

describe('journals an earlier build left', () => {
  it('reads them from the directory earlier builds wrote, ignoring fields it does not use', () => {
    expect(quirkydMigrationCutoverJournalDirectory(userDataPath)).toBe(
      join(userDataPath, 'quirkyd-migration-cutovers')
    )
    seed(userDataPath, cutover('m-1', 'ssh-1', { repositoryIds: ['repo-1'] }))
    expect(listQuirkydMigrationSourceCutovers(userDataPath)).toEqual([
      expect.objectContaining({
        migrationId: 'm-1',
        manifest: { payload: { repositories: [{ id: 'repo-1' }], folderWorkspaces: [] } }
      })
    ])
  })

  it.each([
    ['corrupt JSON', 'migration-1', '{not json'],
    ['an unknown version', 'migration-1', JSON.stringify({ ...cutover(), version: 2 })],
    ['a file named for another migration', 'other', JSON.stringify(cutover())]
  ])('fails closed on %s', (_label, id, contents) => {
    write(id, contents)
    expect(() => listQuirkydMigrationSourceCutovers(userDataPath)).toThrow('stays fenced')
  })

  it('calls a move unfinished only while nothing for that host ever committed', () => {
    saveServer()
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')).toBeNull()
    seed(userDataPath, { ...cutover('m-1'), phase: 'destination-staged' })
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')?.migrationId).toBe('m-1')
    seed(userDataPath, { ...cutover('m-1'), phase: 'destination-committed' })
    seed(userDataPath, { ...cutover('m-2'), supersedesMigrationId: 'm-1' })
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')).toBeNull()
  })

  it('ignores, but keeps, an uncommitted move into a server this desktop no longer has', () => {
    saveServer()
    seed(userDataPath, cutover('m-gone', 'ssh-1', { environmentId: 'env-gone' }))
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')).toBeNull()
    // It must not fork the chain of a move that can still be finished either.
    seed(userDataPath, { ...cutover('m-live'), phase: 'destination-staged' })
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')?.migrationId).toBe('m-live')
    expect(listQuirkydMigrationSourceCutovers(userDataPath)).toHaveLength(2)
  })

  it('refuses two journals for one host that do not form a chain', () => {
    saveServer()
    seed(userDataPath, cutover('m-1'))
    seed(userDataPath, cutover('m-2'))
    expect(() => findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')).toThrow(
      'journals name SSH target'
    )
  })

  it('removes only the journals naming that host and server', () => {
    seed(userDataPath, cutover('m-1', 'ssh-1'))
    seed(userDataPath, cutover('m-2', 'ssh-2'))
    removeQuirkydMigrationJournalsForDestination(userDataPath, 'ssh-1', 'env-1')
    expect(listQuirkydMigrationSourceCutovers(userDataPath).map((c) => c.migrationId)).toEqual([
      'm-2'
    ])
  })
})
