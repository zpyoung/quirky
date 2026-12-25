import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { MAPPING_FILE, MAPPING_MIGRATIONS, openMappingDb } from './mapping-db'
import { MappingStore, type NewMapping } from './mapping-store'

const MAPPING: NewMapping = {
  id: 'mapping-1',
  linkId: 'link-1',
  projectKey: 'project:p1',
  objectiveId: 'watcher-1',
  requirementId: 'R3',
  scenarioId: 'SC-2',
  requirementRevision: 1,
  requirementDigest: 'requirement',
  obligationDigest: 'obligation',
  sourceDigest: 'source',
  generationId: 'generation',
  workspaceId: 'worktree:w1',
  replaces: null,
  proposer: 'agent',
  confidence: 'high',
  rationale: 'It writes the earlier contents back.',
  expects: null,
  kind: 'missing',
  alternatives: [{ is: 'nowhere' }]
}
const CONFIRM = {
  projectKey: MAPPING.projectKey,
  id: MAPPING.id,
  revision: 1,
  decision: 'confirmed',
  choice: 0,
  reason: null,
  actor: 'desktop'
} as const

function folder() {
  const directory = mkdtempSync(join(tmpdir(), 'code-mappings-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  return { directory, file: join(directory, MAPPING_FILE) }
}

function opened(directory: string, migrations?: readonly string[]) {
  const db = openMappingDb(directory, migrations)!
  onTestFinished(() => {
    if (db.isOpen) {
      db.close()
    }
  })
  return { db, store: new MappingStore(db) }
}

it('leaves the file of a newer version and a damaged one exactly as they are', () => {
  const { directory, file } = folder()
  const newer = new DatabaseSync(file)
  newer.exec("CREATE TABLE decisions (text TEXT); INSERT INTO decisions VALUES ('keep')")
  newer.exec('PRAGMA user_version = 99')
  newer.close()
  for (const bytes of [readFileSync(file), Buffer.from('not a database '.repeat(400))]) {
    writeFileSync(file, bytes)
    expect(openMappingDb(directory)).toBeNull()
    expect(readFileSync(file).equals(bytes)).toBe(true)
  }
})

it('brings an older file to the next version with every decision, or changes nothing', () => {
  const { directory } = folder()
  const { db, store } = opened(directory)
  store.propose(MAPPING, [])
  store.decide(CONFIRM)
  db.close()

  const broken = 'CREATE TABLE notes (text TEXT) STRICT; INSERT INTO nowhere VALUES (1);'
  expect(openMappingDb(directory, [...MAPPING_MIGRATIONS, broken])).toBeNull()
  const next = opened(directory, [
    ...MAPPING_MIGRATIONS,
    'CREATE TABLE notes (text TEXT) STRICT; ALTER TABLE mappings ADD COLUMN note TEXT;'
  ])
  expect(next.db.prepare('PRAGMA user_version').get()).toEqual({
    user_version: MAPPING_MIGRATIONS.length + 1
  })
  expect(next.store.get(MAPPING.projectKey, MAPPING.id)).toMatchObject({
    decision: 'confirmed',
    decidedOn: 'desktop',
    revision: 2
  })
  expect(next.store.events(MAPPING.id).map(({ kind }) => kind)).toEqual(['proposed', 'confirmed'])
})

it('keeps the decisions of a file from before there were rules, which can hold one now', () => {
  const { directory, file } = folder()
  const beforeRules = MAPPING_MIGRATIONS.slice(0, 1)
  const { db: old } = opened(directory, beforeRules)
  old.exec(`
    INSERT INTO mappings VALUES ('mapping-1', 'link-1', 'project:p1', 'watcher-1', 'R3', 'SC-2', 1,
      'requirement', 'obligation', 'source', 'generation', 'worktree:w1', 1,
      '{"kind":"missing","alternatives":[{"is":"nowhere"}]}', 0, NULL, 'confirmed', 2, 'agent',
      'desktop', 'high', 'It writes the earlier contents back.', 100, 200);
    INSERT INTO events VALUES ('mapping-1', 100, 'proposed', 'agent', NULL),
      ('mapping-1', 200, 'confirmed', 'desktop', NULL);
  `)
  old.close()

  const { db, store } = opened(directory)
  expect(store.get(MAPPING.projectKey, MAPPING.id)).toMatchObject({
    ...MAPPING,
    decision: 'confirmed',
    revision: 2,
    decidedAt: 200
  })
  expect(store.events(MAPPING.id).map(({ kind }) => kind)).toEqual(['proposed', 'confirmed'])
  const expects = { rule: 'once' as const, environments: ['ci'], steps: 'traces/steps.json' }
  store.propose({ ...MAPPING, id: 'mapping-2', expects }, [])
  expect(store.get(MAPPING.projectKey, 'mapping-2')?.expects).toEqual(expects)
  db.close()

  const bytes = readFileSync(file)
  expect(openMappingDb(directory, beforeRules)).toBeNull()
  expect(readFileSync(file).equals(bytes)).toBe(true)
})

it('writes a decision and its event together, for the version that was read', () => {
  const { db, store } = opened(folder().directory)
  store.propose(MAPPING, [])
  db.exec(`CREATE TEMP TRIGGER refuse_events BEFORE INSERT ON events
           BEGIN SELECT RAISE(ABORT, 'full'); END`)
  expect(() => store.decide(CONFIRM)).toThrow('mappings_unavailable')
  expect(store.get(MAPPING.projectKey, MAPPING.id)).toMatchObject({
    decision: 'proposed',
    revision: 1
  })
  db.exec('DROP TRIGGER refuse_events')
  expect(store.decide(CONFIRM)).toMatchObject({ decision: 'confirmed', revision: 2 })
  expect(store.decide({ ...CONFIRM, decision: 'rejected' })).toBe('mapping_changed')
})

it('replaces an open suggestion that no longer holds and never a decision', () => {
  const { store } = opened(folder().directory)
  store.propose(MAPPING, [])
  store.propose({ ...MAPPING, id: 'mapping-2' }, [MAPPING.id])
  const ids = () => store.ofLink(MAPPING.projectKey, MAPPING.linkId).map(({ id }) => id)
  expect(ids()).toEqual(['mapping-2'])
  store.decide({ ...CONFIRM, id: 'mapping-2' })
  store.propose({ ...MAPPING, id: 'mapping-3' }, ['mapping-2'])
  expect(ids()).toEqual(['mapping-2', 'mapping-3'])
})

it('keeps what people decided about a link that was suggested again', () => {
  const { store } = opened(folder().directory)
  store.propose(MAPPING, [])
  store.decide({ ...CONFIRM, decision: 'rejected', reason: 'Wrong place' })
  store.propose({ ...MAPPING, proposer: 'desktop' }, [])
  store.propose({ ...MAPPING, id: 'mapping-2' }, [MAPPING.id])
  expect(store.ofLink(MAPPING.projectKey, MAPPING.linkId)).toHaveLength(2)
  expect(store.events(MAPPING.id)).toMatchObject([
    { kind: 'proposed', actor: 'agent' },
    { kind: 'rejected', actor: 'desktop', reason: 'Wrong place' },
    { kind: 'proposed', actor: 'desktop' }
  ])
})

it('keeps the links of two projects apart, also when one of them ends', () => {
  const { store } = opened(folder().directory)
  const other = { ...MAPPING, id: 'mapping-2', projectKey: 'project:p2' }
  store.propose(MAPPING, [])
  store.propose(other, [])
  const idsOf = (projectKey: string) => store.ofLink(projectKey, MAPPING.linkId).map(({ id }) => id)
  expect([idsOf('project:p1'), idsOf('project:p2')]).toEqual([['mapping-1'], ['mapping-2']])
  expect(store.get('project:p1', other.id)).toBeNull()
  expect(store.decide({ ...CONFIRM, id: other.id })).toBe('mapping_changed')
  store.purge(['project:p2'])
  expect([idsOf('project:p1'), idsOf('project:p2')]).toEqual([[], ['mapping-2']])
  expect(store.events('mapping-1')).toEqual([])
})
