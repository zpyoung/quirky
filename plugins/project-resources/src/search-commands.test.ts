import type { Invocation } from '@quirky/plugin-sdk'
import { SAVED_BUILD_ADDRESS } from '@quirky/plugin-sdk/live-resources-fixtures'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { collectionSchema, membershipSchema } from './collection'
import {
  APP,
  DESKTOP,
  entryOf,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  TWIN,
  prepareResourceCommands
} from './fixtures/command-caller'
import { seedSearchFixture, HIDDEN } from './fixtures/search-fixture'
import { searchFieldSchema } from './store/search-index'

const useSchema = z.strictObject({
  route: z.string(),
  kind: z.literal('collection'),
  id: z.string(),
  name: z.string(),
  basis: z.literal('curated')
})
const okSchema = z.object({ ok: z.literal(true), value: z.unknown() })
const searchSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      route: z.string(),
      projectKey: z.string(),
      project: z.string(),
      id: z.string(),
      title: z.string(),
      source: z.strictObject({
        kind: z.string(),
        itemType: z.string().optional(),
        item: z.string().optional()
      }),
      collectionId: z.string().nullable(),
      matches: z.array(
        z.strictObject({
          field: searchFieldSchema,
          excerpt: z.string(),
          use: z.string().nullable()
        })
      ),
      uses: z.array(useSchema),
      useCount: z.number()
    })
  ),
  total: z.number(),
  nextCursor: z.string().nullable()
})
const backlinksSchema = z.strictObject({
  items: z.array(useSchema),
  total: z.number(),
  nextCursor: z.string().nullable()
})
const NOTHING = { items: [], total: 0, nextCursor: null }

const mac = prepareResourceCommands()
const server = prepareResourceCommands()
const { host, call, save } = mac

const succeed = async (reply: Promise<unknown>) => okSchema.parse(await reply).value
const change = (command: string, input: object, projectKey = APP) =>
  succeed(call(command, { projectKey, operationId: nextOperation(), ...input }))
async function search(query: string, input: object = {}, caller?: Invocation, on = mac) {
  return searchSchema.parse(await succeed(on.call('resources.search', { query, ...input }, caller)))
}
const titles = async (query: string, input: object = {}, caller?: Invocation) =>
  (await search(query, input, caller)).items.map(({ title }) => title)

async function inCollection(name: string, resourceId: string, text: object) {
  const { collection } = z
    .object({ collection: collectionSchema })
    .parse(await change('collections.create', { name }))
  const { memberships } = z.object({ memberships: z.array(membershipSchema) }).parse(
    await change('collections.add', {
      id: collection.id,
      expectedRevision: 1,
      members: [{ resourceId, ...text }]
    })
  )
  return { collection, membership: memberships[0]! }
}

function recordTiming(name: string, milliseconds: number) {
  const line = `Project Resources search, 2,000 entries, ${name}: ${milliseconds.toFixed(1)} ms`
  console.info(line)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`)
  }
}
async function timed<T>(name: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now()
  const value = await work()
  recordTiming(name, performance.now() - start)
  return value
}

it('pages through 2,000 entries on each of two hosts without a gap, a repeat or a hidden count', async () => {
  const visible = { ...DESKTOP, projectKeys: [APP, NOTES] }
  for (const [name, on] of Object.entries({ mac, server })) {
    const expected = seedSearchFixture(on.host.directory, name)
    const pages = [await timed(`${name}, cold`, () => search('runner', {}, visible, on))]
    await timed(`${name}, warm`, () => search('runner', {}, visible, on))
    for (let cursor = pages[0]!.nextCursor; cursor; cursor = pages.at(-1)!.nextCursor) {
      pages.push(await search('runner', { cursor }, visible, on))
    }
    const items = pages.flatMap((page) => page.items)
    expect(pages.slice(0, -1).map((page) => page.items.length)).toEqual(
      Array(pages.length - 1).fill(50)
    )
    expect(items.map(({ id }) => id)).toEqual(expected)
    expect(new Set(pages.map(({ total }) => total))).toEqual(new Set([expected.length]))
    expect(new Set(items.map(({ projectKey }) => projectKey))).toEqual(new Set([APP, NOTES]))
    expect(JSON.stringify(pages)).not.toContain(HIDDEN)
    expect(await search(HIDDEN, {}, visible, on)).toEqual(NOTHING)
    expect(await search(HIDDEN, { projectKeys: [TWIN] }, visible, on)).toEqual(NOTHING)
  }
  // The same links have the same names on both hosts, but no ID or route of one works on the other.
  const [first] = (await search('runner', {}, visible)).items
  expect(await search(first!.route, {}, visible, server)).toEqual(NOTHING)
}, 60_000)

it('finds names, addresses, notes, snippets and collection text, best match first', async () => {
  const guide = (await save(APP, `${PAGE}/costs`, 'Résumé of Costs')).entry
  await save(NOTES, 'https://example.com/other', 'Costs')
  const snippet = entryOf(
    await call('resources.save', {
      projectKey: APP,
      operationId: nextOperation(),
      target: { kind: 'snippet', text: 'First line\nask  about\tcosts   again' }
    })
  ).entry
  await change('resources.annotate', {
    id: guide.id,
    expectedRevision: 1,
    description: `${'Long introduction. '.repeat(20)}The July baseline is here.`,
    assumption: null,
    sourceRevision: 'v42'
  })
  await inCollection('Onboarding', snippet.id, { purpose: 'Shown to newcomers', note: 'Day two' })

  expect(await titles('costs')).toEqual(['Costs', 'Résumé of Costs', 'First line'])
  expect(await titles('RESUME costs')).toEqual(['Résumé of Costs'])
  expect(await titles('example.com/other')).toEqual(['Costs'])
  expect(await titles('v42')).toEqual(['Résumé of Costs'])
  expect(await titles('costs missing')).toEqual([])
  expect((await search('july baseline')).items[0]?.matches).toEqual([
    {
      field: 'note',
      excerpt: expect.stringMatching(/^….*The July baseline is here\.$/),
      use: null
    }
  ])
  expect((await search('day')).items).toMatchObject([
    {
      title: 'First line',
      project: 'App · Client',
      source: { kind: 'snippet' },
      matches: [{ field: 'use', excerpt: 'Day two', use: 'Onboarding' }],
      uses: [{ kind: 'collection', name: 'Onboarding', basis: 'curated' }],
      useCount: 1
    }
  ])
  expect((await search('ask costs')).items[0]?.matches[0]?.excerpt).toBe(
    'First line ask about costs again'
  )
})

it('searches one collection or workspace without the text of another', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  const costs = await inCollection('Costs', entry.id, { purpose: 'Runner minutes', label: 'Bill' })
  await inCollection('Onboarding', entry.id, { purpose: 'Read on day one' })
  const within = (kind: string, id: string) => ({ association: { kind, id } })
  const inCosts = within('collection', costs.collection.id)
  expect((await search('minutes', inCosts)).items).toMatchObject([
    { title: 'Bill', collectionId: costs.collection.id }
  ])
  expect(await titles('guide', inCosts)).toEqual(['Bill'])
  expect(await search('day', inCosts)).toEqual(NOTHING)
  expect(await titles('day')).toEqual(['Guide'])
  expect(await search('guide', within('workstream', 'unlinked'))).toEqual(NOTHING)

  const workspaceKey = 'worktree:repo-app::/work/app'
  await change('resources.save', {
    target: { kind: 'workspace-path', workspaceKey, path: 'docs/guide.md' }
  })
  expect(await titles('guide', within('workspace', workspaceKey))).toEqual(['docs/guide.md'])
  expect(await search('/work/app')).toEqual(NOTHING)
})

it('finds a live resource in its collection and never treats it as a file', async () => {
  const address = { ...SAVED_BUILD_ADDRESS, projectKey: APP }
  const request = { projectKey: APP, operationId: nextOperation() }
  const { entry } = entryOf(
    await call('resources.save', { ...request, target: { kind: 'live', address } })
  )
  const { collection } = await inCollection('Builds', entry.id, { purpose: 'Watch the nightly' })
  const association = { kind: 'collection', id: collection.id }
  expect((await search('nightly', { association }, PAIRED)).items).toMatchObject([
    { id: entry.id, title: address.key, source: { kind: 'live' }, collectionId: collection.id }
  ])
  expect(await call('resources.check', { projectKey: APP, ids: [entry.id] })).toMatchObject({
    value: { states: [{ health: { state: 'unknown', reason: 'not_checkable' }, repairs: [] }] }
  })
  expect(await call('resources.open', { projectKey: APP, id: entry.id })).toMatchObject({
    code: 'invalid_argument'
  })
  expect(host.files.inspect).not.toHaveBeenCalled()
  expect(host.files.open).not.toHaveBeenCalled()
})

const indexed = () => {
  const db = new DatabaseSync(join(host.directory, 'project-resources.db'))
  try {
    return db.prepare('SELECT * FROM search_index ORDER BY project_key, resource_id').all()
  } finally {
    db.close()
  }
}
function emptyIndex() {
  const db = new DatabaseSync(join(host.directory, 'project-resources.db'))
  db.exec('DELETE FROM search_index')
  db.close()
}

it('answers the same after live edits as after building the index again', async () => {
  const first = (await save(APP, `${PAGE}/first`, 'Alpha plan')).entry
  const second = (await save(APP, `${PAGE}/second`, 'Beta plan')).entry
  const third = (await save(APP, `${PAGE}/third`, 'Gamma plan')).entry
  const costs = await inCollection('Costs', first.id, { purpose: 'Before plan' })
  const other = await inCollection('Other', second.id, { purpose: 'Leaving plan' })
  const edits: [string, object][] = [
    ['resources.rename', { id: first.id, expectedRevision: 1, label: 'Delta plan' }],
    [
      'resources.annotate',
      {
        id: second.id,
        expectedRevision: 1,
        description: 'Noted plan',
        assumption: null,
        sourceRevision: null
      }
    ],
    [
      'memberships.update',
      {
        id: costs.membership.id,
        expectedRevision: 1,
        purpose: 'After plan',
        label: null,
        note: null
      }
    ],
    ['collections.rename', { id: costs.collection.id, expectedRevision: 2, name: 'Spending' }],
    ['collections.delete', { id: other.collection.id, expectedRevision: 2 }],
    ['resources.unlink', { id: third.id, expectedRevision: 1 }]
  ]
  await search('plan')
  for (const [command, input] of edits) {
    await change(command, input)
    const live = [await search('plan'), await search('spending'), indexed()]
    emptyIndex()
    expect([await search('plan'), await search('spending'), indexed()]).toEqual(live)
  }
  const [plans, [spending], ...gone] = await Promise.all(
    ['plan', 'spending', 'alpha', 'before', 'costs', 'leaving', 'gamma'].map((word) => titles(word))
  )
  expect(plans?.toSorted()).toEqual(['Beta plan', 'Delta plan'])
  expect(spending).toBe('Delta plan')
  expect(gone).toEqual([[], [], [], [], []])
})

it('follows a copied link until its use, its resource or its project is taken away', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  const costs = await inCollection('Costs', entry.id, { purpose: 'Why', label: 'Bill' })
  const [found] = (await search('guide')).items
  const [use] = found!.uses
  expect(`${found!.route} ${use!.route}`).not.toMatch(/guide|app|costs/i)
  expect((await search(found!.route)).items).toMatchObject([{ id: entry.id, collectionId: null }])
  expect((await search(use!.route)).items).toMatchObject([
    { id: entry.id, title: 'Bill', collectionId: costs.collection.id }
  ])

  const unknown = await search('quirky://resources/res_00000000-0000-4000-8000-000000000000')
  expect(unknown).toEqual(NOTHING)
  expect(await search(found!.route, {}, { ...PAIRED, projectKeys: [NOTES] })).toEqual(unknown)
  await change('memberships.remove', { id: costs.membership.id, expectedRevision: 1 })
  expect(await search(use!.route)).toEqual(unknown)
  expect((await search(found!.route)).total).toBe(1)
  host.approved = [TWIN, NOTES]
  expect(await search(found!.route)).toEqual(unknown)
  host.approved = [APP]
  await change('resources.unlink', { id: entry.id, expectedRevision: 1 })
  expect(await search(found!.route)).toEqual(unknown)
})

it('pages the uses of a resource in one order while they change', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  const added = []
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
    added.push(await inCollection(name, entry.id, { purpose: 'Why' }))
  }
  const page = async (input: object) =>
    backlinksSchema.parse(
      await succeed(
        call('resources.backlinks', { projectKey: APP, id: entry.id, limit: 2, ...input }, PAIRED)
      )
    )
  const first = await page({})
  await change('collections.rename', {
    id: added[0]!.collection.id,
    expectedRevision: 2,
    name: 'Zero'
  })
  const second = await page({ cursor: first.nextCursor })
  const third = await page({ cursor: second.nextCursor })
  const seen = [first, second, third].flatMap(({ items }) => items.map(({ id }) => id))
  expect(seen.toSorted()).toEqual(added.map(({ collection }) => collection.id).toSorted())
  expect([first.total, third.nextCursor]).toEqual([5, null])
  const [found] = (await search('guide')).items
  expect([found!.uses.length, found!.useCount]).toEqual([3, 5])
})

it('refuses the cursor of another query or of projects that changed', async () => {
  for (const name of ['one', 'two', 'three']) {
    await save(APP, `${PAGE}/${name}`, `Guide ${name}`)
  }
  const { nextCursor: cursor } = await search('guide', { limit: 1 })
  const refused = { ok: false, code: 'invalid_cursor' }
  expect(await call('resources.search', { query: 'one', cursor })).toMatchObject(refused)
  expect((await search('guide', { limit: 1, cursor })).items).toHaveLength(1)
  host.approved = [APP]
  expect(await call('resources.search', { query: 'guide', cursor })).toMatchObject(refused)
  expect(await call('resources.search', { query: 'guide', limit: 51 })).toMatchObject({
    code: 'invalid_argument'
  })
})
