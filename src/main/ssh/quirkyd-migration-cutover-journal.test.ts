import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')).toBeNull()
    seed(userDataPath, { ...cutover('m-1'), phase: 'destination-staged' })
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')?.migrationId).toBe('m-1')
    seed(userDataPath, { ...cutover('m-1'), phase: 'destination-committed' })
    seed(userDataPath, { ...cutover('m-2'), supersedesMigrationId: 'm-1' })
    expect(findUnfinishedQuirkydMigration(userDataPath, 'ssh-1')).toBeNull()
  })

  it('refuses two journals for one host that do not form a chain', () => {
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
