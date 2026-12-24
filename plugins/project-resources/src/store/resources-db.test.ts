import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import {
  APP,
  nextOperation,
  NOTES,
  PAGE,
  prepareResourceCommands
} from '../fixtures/command-caller'

const V1 = readFileSync(join(import.meta.dirname, '../fixtures/store-v1.sql'), 'utf8')
const GUIDE = 'res_00000000-0000-4000-8000-00000000000a'
const { host, call, save, list } = prepareResourceCommands()

function inStore<T>(work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(host.directory, 'project-resources.db'))
  try {
    return work(db)
  } finally {
    db.close()
  }
}
const versionOf = (db: DatabaseSync) => db.prepare('PRAGMA user_version').get()?.user_version

it('upgrades a version 1 store and keeps its resources, order and receipts', async () => {
  inStore((db) => db.exec(V1))
  expect((await list(APP)).items).toMatchObject([
    { version: 2, user: { label: null }, guidance: null, pinnedAt: null, revision: 1 },
    { version: 2, id: GUIDE, user: { label: 'Team guide' }, revision: 2, createdAt: 1790000000000 }
  ])
  expect((await list(NOTES)).items).toMatchObject([{ source: { url: PAGE } }])
  expect(inStore(versionOf)).toBe(2)

  const target = { kind: 'url', url: PAGE }
  const earlierSave = { projectKey: APP, operationId: 'operation-save-1', target, label: 'Guide' }
  expect(await call('resources.save', earlierSave)).toMatchObject({
    ok: true,
    value: { status: 'saved', entry: { id: GUIDE, user: { label: 'Team guide' } } }
  })
  const id = 'res_00000000-0000-4000-8000-00000000000c'
  expect(
    await call('resources.unlink', {
      projectKey: APP,
      operationId: 'operation-unlink-1',
      id,
      expectedRevision: 1
    })
  ).toEqual({ ok: true, value: { status: 'unlinked', id } })

  const description = 'Read before changing CI'
  expect(
    await call('resources.annotate', {
      projectKey: APP,
      operationId: nextOperation(),
      id: GUIDE,
      expectedRevision: 2,
      description,
      assumption: null,
      sourceRevision: null
    })
  ).toMatchObject({ ok: true, value: { entry: { guidance: { description }, revision: 3 } } })
})

it('leaves a version 1 store as it was when the upgrade fails', async () => {
  inStore((db) => {
    db.exec(V1)
    db.exec('CREATE TABLE memberships(unexpected TEXT)')
  })
  await expect(call('resources.list', { projectKey: APP })).rejects.toThrow(/already exists/)
  inStore((db) => {
    expect(versionOf(db)).toBe(1)
    expect(db.prepare('SELECT * FROM resources').get()).not.toHaveProperty('guidance_json')
    expect(db.prepare('SELECT resource_id FROM receipts').all()).toHaveLength(2)
    db.exec('DROP TABLE memberships')
  })
  expect((await list(APP)).items).toHaveLength(2)
})

it('refuses a store or an entry from a newer plugin and changes nothing', async () => {
  await save(APP, PAGE)
  const refused = { ok: false, code: 'unsupported_version' }
  const snapshot = (db: DatabaseSync) => [
    versionOf(db),
    db.prepare('SELECT sql FROM sqlite_schema ORDER BY name').all(),
    db.prepare('SELECT * FROM resources').all()
  ]
  const newer = inStore((db) => {
    db.exec('PRAGMA user_version = 3')
    return snapshot(db)
  })
  expect(await call('resources.list', { projectKey: APP })).toMatchObject(refused)
  expect(
    await call('collections.create', {
      projectKey: APP,
      operationId: nextOperation(),
      name: 'Costs'
    })
  ).toMatchObject(refused)
  expect(inStore(snapshot)).toEqual(newer)

  inStore((db) => db.exec('PRAGMA user_version = 2; UPDATE resources SET version = 3'))
  expect(await call('resources.list', { projectKey: APP })).toMatchObject(refused)
})
