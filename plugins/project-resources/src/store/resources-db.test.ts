import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { z } from 'zod'
import {
  APP,
  nextOperation,
  NOTES,
  PAGE,
  prepareResourceCommands
} from '../fixtures/command-caller'
import { copyOf } from '../fixtures/copied-text'
import { presetOf, terminal } from '../fixtures/saved-presets'
import { digestOfSuggestionPayload, type SuggestionPayload } from '../agent-suggestion'
import { storesOf } from '../project-stores'
import { AGENT_POLICIES_V12 } from './agent-policy-schema'

const V1 = readFileSync(join(import.meta.dirname, '../fixtures/store-v1.sql'), 'utf8')
const V2 = readFileSync(join(import.meta.dirname, '../fixtures/store-v2.sql'), 'utf8')
const V3 = readFileSync(join(import.meta.dirname, '../fixtures/store-v3.sql'), 'utf8')
const V4 = readFileSync(join(import.meta.dirname, '../fixtures/store-v4.sql'), 'utf8')
const V5 = readFileSync(join(import.meta.dirname, '../fixtures/store-v5.sql'), 'utf8')
const V6 = readFileSync(join(import.meta.dirname, '../fixtures/store-v6.sql'), 'utf8')
const V7 = readFileSync(join(import.meta.dirname, '../fixtures/store-v7.sql'), 'utf8')
const V8 = readFileSync(join(import.meta.dirname, '../fixtures/store-v8.sql'), 'utf8')
const V9 = readFileSync(join(import.meta.dirname, '../fixtures/store-v9.sql'), 'utf8')
const V10 = readFileSync(join(import.meta.dirname, '../fixtures/store-v10.sql'), 'utf8')
const V11 = readFileSync(join(import.meta.dirname, '../fixtures/store-v11.sql'), 'utf8')
const GUIDE = 'res_00000000-0000-4000-8000-00000000000a'
const presetPage = z.object({
  value: z.object({ items: z.array(z.object({ name: z.string() })) })
})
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
    { version: 5, user: { label: null }, guidance: null, pinnedAt: null, revision: 1 },
    { version: 5, id: GUIDE, user: { label: 'Team guide' }, revision: 2, createdAt: 1790000000000 }
  ])
  expect((await list(NOTES)).items).toMatchObject([{ source: { url: PAGE } }])
  expect(inStore(versionOf)).toBe(13)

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

it('upgrades a version 2 store and keeps its paths, collections and receipts', async () => {
  inStore((db) => db.exec(V2))
  const workspaceKey = 'worktree:repo-app::/work/app'
  const { items } = await list(APP)
  expect(items).toMatchObject([
    {
      version: 5,
      id: GUIDE,
      source: { kind: 'project-path', path: 'docs/plan.md' },
      user: { label: 'The plan' },
      guidance: { description: 'Read before changing CI' },
      revision: 3
    },
    { version: 5, source: { kind: 'workspace-path', path: 'src', workspaceKey } }
  ])
  expect(await call('collections.list', { projectKey: APP })).toMatchObject({
    value: { items: [{ name: 'Costs', size: 1 }] }
  })
  // The digest of a request from before files had more fields still identifies its retry.
  const earlierSave = {
    projectKey: APP,
    operationId: 'operation-save-1',
    target: { kind: 'workspace-path', workspaceKey, path: './src' }
  }
  expect(await call('resources.save', earlierSave)).toMatchObject({
    ok: true,
    value: { status: 'saved', entry: { id: items[1].id } }
  })
})

it('upgrades a version 3 store and finds what it already had', async () => {
  inStore((db) => db.exec(V3))
  const find = (query: string) => call('resources.search', { query })
  expect(await find('changing ci')).toMatchObject({
    value: { total: 1, items: [{ id: GUIDE, title: 'The plan', uses: [{ name: 'Costs' }] }] }
  })
  expect(await find('budget')).toMatchObject({ value: { items: [{ title: 'Budget.numbers' }] } })
  expect(await find('handle')).toMatchObject({ value: { total: 0 } })
  expect((await list(APP)).items).toHaveLength(3)
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 4 store and keeps everything in it with people', async () => {
  inStore((db) => db.exec(V4))
  const { items } = await list(APP)
  expect(items).toHaveLength(3)
  for (const entry of items) {
    expect(entry).toMatchObject({ version: 5, excerpt: null, visibility: 'people' })
  }
  expect(await call('resources.search', { query: 'changing ci' })).toMatchObject({
    value: { items: [{ id: GUIDE }] }
  })
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 5 store and links what was already in it', async () => {
  inStore((db) => db.exec(V5))
  expect((await list(APP)).items).toMatchObject([
    { id: GUIDE, excerpt: 'We agreed on the July baseline', visibility: 'agents' },
    { excerpt: null, visibility: 'people' },
    { excerpt: null, visibility: 'people' }
  ])
  for (const id of [GUIDE, 'col_00000000-0000-4000-8000-000000000001']) {
    expect(
      await call('associations.link', {
        projectKey: APP,
        operationId: nextOperation(),
        subject: { kind: id === GUIDE ? 'resource' : 'collection', id },
        target: { kind: 'project', id: APP },
        purpose: 'House style',
        note: null
      })
    ).toMatchObject({ ok: true, value: { status: 'linked' } })
  }
  // The project is linked to the resource and to its collection, and counts once.
  expect(await call('resources.search', { query: 'house style' })).toMatchObject({
    value: {
      items: [
        {
          id: GUIDE,
          uses: expect.arrayContaining([
            expect.objectContaining({ name: 'Costs' }),
            expect.objectContaining({ name: 'App' })
          ]),
          useCount: 2
        }
      ]
    }
  })
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 6 store and binds each resource to the revision it was saved with', async () => {
  inStore((db) => db.exec(V6))
  const { items } = await list(APP)
  expect(items.map(({ binding, revision }) => [binding, revision])).toEqual([
    [{ revision: 1, sourceRevision: null, boundAt: 1790000000000 }, 3],
    [{ revision: 1, sourceRevision: '3', boundAt: 1790000001600 }, 1],
    [{ revision: 1, sourceRevision: null, boundAt: 1790000001500 }, 1],
    [{ revision: 1, sourceRevision: null, boundAt: 1790000001000 }, 1]
  ])
  // Nothing was checked before, and an upgrade never claims that it was.
  expect(await call('resources.list', { projectKey: APP })).toMatchObject({
    value: { health: items.map(({ id }) => ({ id, state: 'unknown', checkedAt: null })) }
  })
  expect(await call('resources.backlinks', { projectKey: APP, id: GUIDE })).toMatchObject({
    value: { total: 2 }
  })
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 7 store and starts its home with the pins in the order they had', async () => {
  inStore((db) => db.exec(V7))
  const folder = 'res_00000000-0000-4000-8000-00000000000b'
  expect(await call('home.read', { projectKey: APP })).toMatchObject({
    ok: true,
    value: {
      note: { lastOutcome: null, nextStep: null, revision: 1, editedAt: null },
      pins: {
        total: 2,
        items: [
          { entry: { id: folder }, shelf: 'pins' },
          { entry: { id: GUIDE }, shelf: 'documentation' }
        ]
      }
    }
  })
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 8 store, which started nothing, and can start work from it', async () => {
  inStore((db) => db.exec(V8))
  expect(await call('home.read', { projectKey: APP })).toMatchObject({
    value: { note: { nextStep: 'Watch errors', revision: 2 }, pins: { total: 2 } }
  })
  expect(await call('starts.list', { projectKey: APP })).toEqual({
    ok: true,
    value: { items: [], nextCursor: null }
  })
  expect(
    await call('starts.plan', {
      projectKey: APP,
      target: 'loop',
      goal: 'Follow the plan',
      workspaceId: 'worktree:repo-app::/work/app',
      resources: [{ id: GUIDE }]
    })
  ).toMatchObject({ ok: true, value: { state: 'draft', summary: 'Follow the plan' } })
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 9 store, keeps what was started and can save a preset', async () => {
  inStore((db) => db.exec(V9))
  expect(await call('starts.list', { projectKey: APP })).toMatchObject({
    value: { items: [{ summary: 'Fix the login page', state: 'applied', reference: 'session-1' }] }
  })
  expect(inStore((db) => db.prepare('SELECT preset_run_id FROM starts').all())).toEqual([
    { preset_run_id: null }
  ])
  const id = inStore((db) =>
    storesOf(db, APP).presets.create({ name: 'Release review', definition: presetOf(terminal(1)) })
  )
  expect(inStore((db) => storesOf(db, APP).presets.list())).toMatchObject([
    { id, name: 'Release review', revision: 1, definition: { steps: [{ title: 'Server' }] } }
  ])
  expect(inStore(versionOf)).toBe(13)
})

it('upgrades a version 10 store, keeps its presets and runs, and can keep an exact copy', async () => {
  inStore((db) => db.exec(V10))
  const [preset] = await call('presets.list', { projectKey: APP }).then(
    (reply) => presetPage.parse(reply).value.items
  )
  expect(preset?.name).toBe('Release review')
  expect(inStore((db) => db.prepare('SELECT status FROM preset_run_steps').all())).toMatchObject([
    { status: 'opened' }
  ])
  const copied = inStore((db) => {
    const { inputs, resources } = storesOf(db, APP)
    const { subjectId } = inputs.save(resources.require(GUIDE), copyOf('Run the checks first.'), 0)
    return [inputs.require(subjectId, 0).state, inputs.textOf(subjectId)]
  })
  expect(copied).toEqual(['kept', 'Run the checks first.'])
  expect(inStore(versionOf)).toBe(13)
})

it('erases copies after their last day the next time it opens, and leaves the rest', async () => {
  const { entry } = await save(APP, PAGE)
  const [old, recent] = inStore((db) =>
    ['old', 'recent'].map((text) => storesOf(db, APP).inputs.save(entry, copyOf(text), 0).subjectId)
  )
  inStore((db) => db.prepare('UPDATE frozen_inputs SET expires_at = 1 WHERE id = ?').run(old))
  await call('resources.list', { projectKey: APP })
  expect(
    inStore((db) => db.prepare('SELECT id, body, state FROM frozen_inputs ORDER BY body').all())
  ).toMatchObject([
    { id: old, body: null, state: 'expired' },
    { id: recent, body: 'recent', state: 'kept' }
  ])
})

it('never changes a binding that was replaced', async () => {
  const { entry } = await save(APP, PAGE)
  inStore((db) =>
    db
      .prepare('INSERT INTO replaced_bindings VALUES (?, ?, ?, 1, ?, NULL, 1, 2, ?)')
      .run('local', APP, entry.id, JSON.stringify(entry.source), 'relinked')
  )
  expect(() =>
    inStore((db) => db.exec("UPDATE replaced_bindings SET source_revision = 'other'"))
  ).toThrow(/never changes/)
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
  const current = Number(inStore(versionOf))
  const newer = inStore((db) => {
    db.exec(`PRAGMA user_version = ${current + 1}`)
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

  inStore((db) => db.exec(`PRAGMA user_version = ${current}; UPDATE resources SET version = 6`))
  expect(await call('resources.list', { projectKey: APP })).toMatchObject(refused)
})

it('upgrades a version 11 store and starts policies human-only with no drafts', async () => {
  inStore((db) => {
    db.exec(V11)
    db.exec('PRAGMA user_version = 11')
  })
  const before = inStore((db) => Number(db.prepare('SELECT count(*) AS n FROM resources').get()?.n))
  const rows = await list(APP)
  expect(rows.items).toHaveLength(before)
  inStore((db) => {
    expect(versionOf(db)).toBe(13)
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_policy_defaults', 'agent_policy_overrides', 'agent_suggestions')"
      )
      .all()
      .map((row) => (row as { name: string }).name)
      .sort()
    expect(tables).toEqual(['agent_policy_defaults', 'agent_policy_overrides', 'agent_suggestions'])
  })
  const policies = z
    .object({
      ok: z.literal(true),
      value: z.object({ default: z.null(), overrides: z.array(z.string()) })
    })
    .parse(await call('policies.read', { projectKey: APP })).value
  expect(policies).toMatchObject({ default: null, overrides: [] })
})

it('upgrades a version 12 store and keeps accepted suggestions without inventing proof', async () => {
  const payload: SuggestionPayload = {
    sources: [{ resourceId: 'res_legacy', revision: 1, bindingRevision: 1 }],
    purpose: 'Legacy purpose',
    suggestedCollectionId: null,
    rationale: 'Legacy rationale',
    retain: 'guidance'
  }
  inStore((db) => {
    db.exec(V11)
    db.exec(AGENT_POLICIES_V12)
    db.exec('PRAGMA user_version = 12')
    db.prepare(
      `INSERT INTO agent_suggestions(id, host_id, project_key, state, payload_json, digest,
         coalesce_key, author_json, expires_at, revision, created_at, updated_at,
         decided_at, decided_by, result_json)
       VALUES ('sug_legacy', 'local', ?, 'accepted', ?, ?, 'legacy-key',
         ?, ?, 2, 1000, 1000, 2000, 'owner', '["res_legacy"]')`
    ).run(
      APP,
      JSON.stringify(payload),
      digestOfSuggestionPayload(payload),
      JSON.stringify({ kind: 'agent', name: 'trusted-local:runtime' }),
      9999999999999
    )
  })
  const listed = z
    .object({
      ok: z.literal(true),
      value: z.object({
        items: z.array(
          z.looseObject({
            id: z.string(),
            state: z.string(),
            acceptedSources: z.array(z.looseObject({})).optional(),
            payload: z.object({ purpose: z.string() })
          })
        )
      })
    })
    .parse(await call('suggestions.list', { projectKey: APP })).value.items
  expect(inStore(versionOf)).toBe(13)
  expect(listed).toEqual([
    expect.objectContaining({
      id: 'sug_legacy',
      state: 'accepted',
      payload: { purpose: 'Legacy purpose' }
    })
  ])
  expect(listed[0]?.acceptedSources).toBeUndefined()
})
