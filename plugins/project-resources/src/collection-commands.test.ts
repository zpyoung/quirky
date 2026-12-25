import type { Invocation } from '@quirky/plugin-sdk'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { collectionSchema, membershipSchema, placementSchema } from './collection'
import {
  APP,
  entryOf,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  TWIN,
  prepareResourceCommands
} from './fixtures/command-caller'
import { resourceEntrySchema } from './resource-entry'

const { host, call, save, list } = prepareResourceCommands()

const okSchema = z.object({ ok: z.literal(true), value: z.unknown() })
const readSchema = z.object({
  collection: collectionSchema,
  items: z.array(z.object({ membership: membershipSchema, entry: resourceEntrySchema })),
  placements: z.array(placementSchema),
  nextCursor: z.string().nullable()
})

const change = (command: string, input: object, projectKey = APP) =>
  call(command, { projectKey, operationId: nextOperation(), ...input })
const succeed = async (reply: Promise<unknown>) => okSchema.parse(await reply).value

async function create(name: string, projectKey = APP) {
  const value = await succeed(change('collections.create', { name }, projectKey))
  return z.object({ collection: collectionSchema }).parse(value).collection
}
async function read(id: string, input: object = {}, caller?: Invocation) {
  const reply = call('collections.read', { projectKey: APP, id, ...input }, caller)
  return readSchema.parse(await succeed(reply))
}
async function add(collectionId: string, purposes: Record<string, string>, projectKey = APP) {
  const listed = await succeed(call('collections.list', { projectKey }))
  const found = z
    .object({ items: z.array(collectionSchema) })
    .parse(listed)
    .items.find(({ id }) => id === collectionId)
  return change(
    'collections.add',
    {
      id: collectionId,
      expectedRevision: found?.revision,
      members: Object.entries(purposes).map(([resourceId, purpose]) => ({ resourceId, purpose }))
    },
    projectKey
  )
}
/** A collection of three links, in the order they were added. */
async function threeLinks() {
  const { id } = await create('Costs')
  const saved = []
  for (const name of ['one', 'two', 'three']) {
    saved.push((await save(APP, `${PAGE}/${name}`, name)).entry)
  }
  await succeed(add(id, Object.fromEntries(saved.map((entry) => [entry.id, 'Baseline']))))
  return { id, saved, members: (await read(id)).items.map(({ membership }) => membership) }
}
const names = async (id: string) =>
  (await read(id)).items.map(({ membership, entry }) => membership.label ?? entry.user.label)

it('explains one link differently in two collections that share its note', async () => {
  const costs = await create('Costs')
  const onboarding = await create('Onboarding')
  const target = { kind: 'url', url: PAGE }
  const first = entryOf(
    await change('resources.save', {
      target,
      addTo: { collectionId: costs.id, expectedRevision: 1, purpose: 'Where minutes go' }
    })
  )
  const second = entryOf(
    await change('resources.save', {
      target,
      addTo: { collectionId: onboarding.id, expectedRevision: 1, purpose: 'Read this first' }
    })
  )
  expect(first.status).toBe('saved')
  expect(second).toEqual({ status: 'exists', entry: first.entry })
  const note = { description: 'July baseline', assumption: null, sourceRevision: 'abc123' }
  await succeed(change('resources.annotate', { id: first.entry.id, expectedRevision: 1, ...note }))

  const [left, right] = [await read(costs.id), await read(onboarding.id)]
  expect(left.items[0].membership.purpose).toBe('Where minutes go')
  expect(right.items[0].membership.purpose).toBe('Read this first')
  for (const { items, placements } of [left, right]) {
    expect(items[0].entry.guidance).toMatchObject({ ...note, author: 'desktop' })
    expect(placements.map(({ collectionName }) => collectionName).sort()).toEqual([
      'Costs',
      'Onboarding'
    ])
  }

  const { membership } = left.items[0]
  await succeed(change('memberships.remove', { id: membership.id, expectedRevision: 1 }))
  expect((await read(costs.id)).items).toEqual([])
  expect((await read(onboarding.id)).items).toEqual(right.items)
  expect((await list(APP)).items).toEqual([right.items[0].entry])
})

it('keeps one membership for each resource in a collection', async () => {
  const { id, saved } = await threeLinks()
  const other = (await save(APP, `${PAGE}/four`)).entry
  const before = await read(id)
  const duplicate = { ok: false, code: 'already_in_collection' }
  expect(await add(id, { [other.id]: 'New', [saved[0].id]: 'Again' })).toMatchObject(duplicate)
  expect(
    await change('resources.save', {
      target: { kind: 'url', url: `${PAGE}/one` },
      label: null,
      addTo: { collectionId: id, expectedRevision: before.collection.revision, purpose: 'Again' }
    })
  ).toMatchObject(duplicate)
  expect(await read(id)).toEqual(before)
})

it('saves nothing when the collection to add to has changed', async () => {
  const { id } = await threeLinks()
  expect(
    await change('resources.save', {
      target: { kind: 'url', url: `${PAGE}/late` },
      addTo: { collectionId: id, expectedRevision: 1, purpose: 'Late' }
    })
  ).toMatchObject({ code: 'revision_conflict', current: { id, size: 3 } })
  expect((await list(APP)).items).toHaveLength(3)
})

it('reorders by the collection revision while an edit and a reorder overlap', async () => {
  const { id, members } = await threeLinks()
  const [one, two, three] = members
  const { revision } = (await read(id)).collection
  const move = (member: string, after: string | null, expectedRevision: number) =>
    change('memberships.move', { id: member, after, expectedRevision })

  await succeed(move(three.id, null, revision))
  expect(await names(id)).toEqual(['three', 'one', 'two'])
  const text = { purpose: 'Compare', label: 'uno', note: 'Only here' }
  await succeed(change('memberships.update', { id: one.id, expectedRevision: 1, ...text }))
  expect(await move(two.id, null, revision)).toMatchObject({
    code: 'revision_conflict',
    current: { id, revision: revision + 1 }
  })
  await succeed(move(three.id, two.id, revision + 1))
  expect(await names(id)).toEqual(['uno', 'two', 'three'])

  expect(
    await change('memberships.update', {
      id: one.id,
      expectedRevision: 1,
      ...text,
      purpose: 'Late'
    })
  ).toMatchObject({ code: 'revision_conflict', current: { ...text, revision: 2 } })
})

it('starts a paged read again when the order changes between pages', async () => {
  const { id, members } = await threeLinks()
  const first = await read(id, { limit: 2 })
  const next = { projectKey: APP, id, limit: 2, cursor: first.nextCursor }
  const rest = readSchema.parse(await succeed(call('collections.read', next)))
  expect([...first.items, ...rest.items].map(({ membership }) => membership)).toEqual(members)
  expect(rest.nextCursor).toBeNull()
  await succeed(
    change('memberships.move', {
      id: members[2].id,
      after: null,
      expectedRevision: first.collection.revision
    })
  )
  expect(await call('collections.read', next)).toMatchObject({ code: 'invalid_cursor' })
})

it('removes a resource from every collection only after each one was confirmed', async () => {
  const { id, saved, members } = await threeLinks()
  const other = await create('Onboarding')
  const removal = { id: saved[0].id, expectedRevision: 1 }
  await succeed(add(other.id, { [saved[0].id]: 'Start here' }))
  const { placements } = await read(other.id)
  expect(
    await change('resources.unlink', { ...removal, confirmedMemberships: [members[0].id] })
  ).toMatchObject({ ok: false, code: 'placements_changed', placements })
  expect(await names(id)).toEqual(['one', 'two', 'three'])

  const { revision } = (await read(id)).collection
  await succeed(
    change('resources.unlink', {
      ...removal,
      confirmedMemberships: placements.map(({ membershipId }) => membershipId)
    })
  )
  expect(await names(id)).toEqual(['two', 'three'])
  expect((await read(id)).collection).toMatchObject({ size: 2, revision: revision + 1 })
  expect((await read(other.id)).items).toEqual([])
})

it('deletes a collection without deleting its resources or their shared note', async () => {
  const { id, saved } = await threeLinks()
  const note = { description: 'Keep me', assumption: null, sourceRevision: null }
  await succeed(change('resources.annotate', { id: saved[0].id, expectedRevision: 1, ...note }))
  const { revision } = (await read(id)).collection
  expect(await change('collections.delete', { id, expectedRevision: revision - 1 })).toMatchObject({
    code: 'revision_conflict'
  })
  await succeed(change('collections.delete', { id, expectedRevision: revision }))
  expect(await call('collections.read', { projectKey: APP, id })).toMatchObject({
    code: 'not_found'
  })
  const { items } = await list(APP)
  expect(items).toHaveLength(3)
  expect(items.find((entry) => entry.id === saved[0].id)?.guidance).toMatchObject(note)
})

it('answers a retried change with its first result', async () => {
  const { id, members } = await threeLinks()
  const { revision } = (await read(id)).collection
  const move = {
    projectKey: APP,
    operationId: nextOperation(),
    id: members[2].id,
    after: null,
    expectedRevision: revision
  }
  const first = await call('memberships.move', move)
  expect(first).toMatchObject({ ok: true, value: { status: 'moved' } })
  expect(await call('memberships.move', move)).toEqual(first)
  expect(await names(id)).toEqual(['three', 'one', 'two'])
  expect(await call('memberships.move', { ...move, after: members[0].id })).toMatchObject({
    code: 'operation_reused'
  })
})

it('keeps collections apart between projects that have the same label', async () => {
  const mine = await create('Costs')
  const theirs = await create('Costs', TWIN)
  const secret = (await save(TWIN, PAGE, 'Unannounced')).entry
  await succeed(add(theirs.id, { [secret.id]: 'Unannounced reason' }, TWIN))
  const unknown = { ok: false, code: 'not_found' }
  expect(await call('collections.read', { projectKey: APP, id: theirs.id })).toMatchObject(unknown)
  expect(await add(mine.id, { [secret.id]: 'Mine' })).toMatchObject(unknown)
  await succeed(
    change('resources.save', {
      target: { kind: 'url', url: PAGE },
      addTo: { collectionId: mine.id, expectedRevision: 1, purpose: 'Mine' }
    })
  )
  const seen = await read(mine.id)
  expect(seen.placements).toHaveLength(1)
  expect(JSON.stringify([seen, await list(APP)])).not.toContain('Unannounced')
})

it('stops curation when the grant is removed and keeps it for when it returns', async () => {
  const { id } = await create('Costs', NOTES)
  const request = { projectKey: NOTES, id }
  const before = await call('collections.read', request)
  host.approved = [APP]
  await expect(call('collections.read', request)).rejects.toThrow(/^scope_denied$/)
  await expect(
    change('collections.rename', { id, expectedRevision: 1, name: 'Spend' }, NOTES)
  ).rejects.toThrow(/^scope_denied$/)
  host.approved = [NOTES]
  expect(await call('collections.read', request)).toEqual(before)
})

it('lets a paired device read a collection without host paths and change nothing', async () => {
  const { id } = await create('Costs')
  const workspaceKey = 'worktree:repo-app::/work/app'
  await succeed(
    change('resources.save', {
      target: { kind: 'workspace-path', workspaceKey, path: 'plan.md' },
      addTo: { collectionId: id, expectedRevision: 1, purpose: 'The plan' }
    })
  )
  const seen = await read(id, {}, PAIRED)
  expect(seen.items[0]).toMatchObject({
    membership: { purpose: 'The plan' },
    entry: { source: { path: 'plan.md' } }
  })
  expect(JSON.stringify(seen)).not.toContain('/work/app')
  const removal = { projectKey: APP, operationId: nextOperation(), id, expectedRevision: 2 }
  expect(await call('collections.delete', removal, PAIRED)).toMatchObject({ code: 'read_only' })
  expect((await read(id)).items).toHaveLength(1)
})

it('keeps markup as written and refuses control characters and credentials', async () => {
  const { id, members } = await threeLinks()
  const update = (text: object) =>
    change('memberships.update', {
      id: members[0].id,
      expectedRevision: 1,
      purpose: 'Baseline',
      label: null,
      note: null,
      ...text
    })
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
  expect(await update({ purpose: 'run\u001b]52;c;AAAA\u0007' })).toMatchObject({
    code: 'invalid_argument'
  })
  const refused = await update({ note: `use ${token}` })
  expect(refused).toMatchObject({ code: 'credentials_refused' })
  expect(JSON.stringify(refused)).not.toContain(token)
  const note = '<script>alert(1)</script>\n[x](javascript:alert(1)) {{purpose}} $(rm -rf ~)'
  await succeed(update({ note }))
  expect((await read(id)).items[0].membership).toMatchObject({ note, revision: 2 })
})

it('lists pinned resources first on every page', async () => {
  const { saved } = await threeLinks()
  await succeed(change('resources.pin', { id: saved[0].id, expectedRevision: 1, pinned: true }))
  const first = await list(APP, { limit: 1 })
  const rest = await list(APP, { limit: 2, cursor: first.nextCursor })
  expect(first.items[0]).toMatchObject({ id: saved[0].id, revision: 2 })
  expect(rest.items.map(({ id }) => id).sort()).toEqual([saved[1].id, saved[2].id].sort())
  expect(rest.nextCursor).toBeNull()
})
