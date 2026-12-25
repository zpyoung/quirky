import type { CaptureDraft } from '@quirky/plugin-sdk'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import {
  APP,
  entryOf,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  prepareResourceCommands
} from './fixtures/command-caller'

const { host, call, list } = prepareResourceCommands()

const createdSchema = z.object({
  value: z.object({ collection: z.object({ id: z.string(), revision: z.number() }) })
})
const captureId = '00000000-0000-4000-8000-000000000001'
const HANDLE = 'c2VhbGVkLWNoYXQ'
const issue = { kind: 'record', pluginKey: 'quirky.issues', type: 'issue', id: 'iss_1' } as const

const draftOf = (draft: Partial<CaptureDraft>): CaptureDraft => ({
  version: 1,
  captureId,
  projectKey: APP,
  suggestedProjectKey: APP,
  title: 'Why the runner is slow',
  source: { kind: 'chat' },
  excerpt: { text: 'We chose the smaller cache.', shortened: false },
  ...draft
})
function picked(draft: Partial<CaptureDraft>, handle: string | null = null) {
  host.captures.confirm.mockResolvedValue({ status: 'ready', draft: draftOf(draft), handle })
}
const request = (input: object = {}) => ({
  projectKey: APP,
  operationId: nextOperation(),
  captureId,
  title: 'Why the runner is slow',
  purpose: null,
  visibility: 'people',
  keepText: false,
  addTo: null,
  ...input
})
const save = (input: object = {}) => call('captures.save', request(input))
const onDisk = () =>
  readdirSync(host.directory)
    .map((name) => readFileSync(join(host.directory, name), 'latin1'))
    .join('')

it('saves each kind of source as a reference, without the text that came with it', async () => {
  host.requests.send.mockResolvedValue({
    available: true,
    result: { state: 'found', title: 'Cache is too large', revision: '4' }
  })
  const cases = [
    [{ source: { kind: 'page', url: PAGE } }, null, { kind: 'link', url: PAGE }],
    [
      { source: { kind: 'page', url: 'https://github.com/acme/app/issues/3' } },
      null,
      { kind: 'tracker', provider: 'github', itemType: 'issue' }
    ],
    [{ source: { kind: 'chat' } }, HANDLE, { kind: 'chat', handle: HANDLE }],
    [
      { source: { kind: 'artifact', expiresAt: 1 } },
      'c2VhbGVkLWZpbGU',
      { kind: 'artifact', handle: 'c2VhbGVkLWZpbGU' }
    ],
    [
      { source: issue },
      null,
      { kind: 'record', recordId: 'iss_1', recordRevision: '4', name: 'Cache is too large' }
    ]
  ] satisfies [Partial<CaptureDraft>, string | null, object][]
  for (const [draft, handle, source] of cases) {
    picked(draft, handle)
    expect(entryOf(await save())).toMatchObject({
      status: 'saved',
      entry: {
        source,
        excerpt: null,
        visibility: 'people',
        provenance: { savedFrom: 'desktop', capturedFrom: draft.source?.kind }
      }
    })
  }
  expect(host.requests.send.mock.calls).toEqual([
    [
      {
        pluginKey: 'quirky.issues',
        projectKey: APP,
        name: 'captures.resolve',
        version: 1,
        input: { type: 'issue', id: 'iss_1' }
      }
    ]
  ])
  expect((await list(APP)).items).toHaveLength(cases.length)
  expect(onDisk()).not.toContain('smaller cache')
})

it('keeps the text, the reason and the audience when the user chooses them', async () => {
  picked({ excerpt: { text: 'We chose the smaller cache.', shortened: true } }, HANDLE)
  const input = { keepText: true, purpose: 'Explains the cache size', visibility: 'agents' }
  const { entry } = entryOf(await save(input))
  expect(entry).toMatchObject({
    excerpt: 'We chose the smaller cache.',
    visibility: 'agents',
    guidance: { description: 'Explains the cache size', author: 'desktop' },
    provenance: { capturedFrom: 'chat', excerptShortened: true }
  })
  expect(await call('resources.search', { query: 'smaller cache' })).toMatchObject({
    value: { items: [{ id: entry.id }] }
  })
  const change = { projectKey: APP, id: entry.id, expectedRevision: 1, visibility: 'people' }
  expect(
    entryOf(await call('resources.share', { ...change, operationId: nextOperation() })).entry
  ).toMatchObject({ visibility: 'people', revision: 2 })
})

it('stores a chat under the name the user gave it, never the one they removed', async () => {
  const secret = `ghp_${'a1B2'.repeat(9)}`
  picked({ title: `Rotate ${secret}` }, HANDLE)
  expect(await save({ title: 'Rotate the token' })).toMatchObject({ ok: true })
  expect((await list(APP)).items).toMatchObject([
    { source: { name: 'Rotate the token' }, user: { label: null } }
  ])
  expect(onDisk()).not.toContain(secret)
})

it('saves terminal output only as a copy the user asked for', async () => {
  picked({ source: { kind: 'terminal' }, excerpt: { text: 'pnpm build', shortened: false } })
  expect(await save()).toMatchObject({ code: 'invalid_argument' })
  expect((await list(APP)).items).toEqual([])
  expect(entryOf(await save({ keepText: true })).entry).toMatchObject({
    source: { kind: 'snippet', text: 'pnpm build' },
    excerpt: null,
    provenance: { capturedFrom: 'terminal' }
  })
})

it('saves once however often it is confirmed', async () => {
  picked({}, HANDLE)
  const first = request({ keepText: true })
  const saved = await call('captures.save', first)
  host.captures.confirm.mockResolvedValue({ status: 'gone' })
  expect(await call('captures.save', first)).toEqual(saved)

  picked({}, HANDLE)
  const again = entryOf(await save({ title: 'Another name', visibility: 'agents' }))
  expect(again).toEqual({ status: 'exists', entry: entryOf(saved).entry })
  expect((await list(APP)).items).toHaveLength(1)
})

it('adds to a collection with its reason, or saves nothing', async () => {
  const created = await call('collections.create', {
    projectKey: APP,
    operationId: nextOperation(),
    name: 'Costs'
  })
  const { id, revision } = createdSchema.parse(created).value.collection
  picked({}, HANDLE)
  const purpose = 'Shows what it costs'
  expect(await save({ addTo: { collectionId: id, expectedRevision: 9 }, purpose })).toMatchObject({
    code: 'revision_conflict'
  })
  expect((await list(APP)).items).toEqual([])
  const addTo = { collectionId: id, expectedRevision: revision }
  expect(await save({ addTo })).toMatchObject({ code: 'invalid_argument' })
  expect(entryOf(await save({ addTo, purpose })).entry.guidance).toBeNull()
  expect(await call('collections.read', { projectKey: APP, id })).toMatchObject({
    value: { items: [{ membership: { purpose } }] }
  })
})

it('saves nothing when the draft, its source or its plugin is gone', async () => {
  for (const [status, code] of [
    ['gone', 'capture_gone'],
    ['other_project', 'other_project'],
    ['source_missing', 'source_missing'],
    ['source_changed', 'source_changed']
  ] as const) {
    host.captures.confirm.mockResolvedValue({ status })
    expect(await save()).toMatchObject({ ok: false, code })
  }
  picked({ source: issue })
  host.requests.send.mockResolvedValue({ available: true, result: { state: 'missing' } })
  expect(await save()).toMatchObject({ code: 'source_missing' })
  host.requests.send.mockResolvedValue({ available: false, reason: 'not_enabled' })
  expect(await save()).toMatchObject({ code: 'source_unavailable' })
  host.requests.send.mockRejectedValue(new Error('scope_denied'))
  expect(await save()).toMatchObject({ code: 'source_unavailable' })
  expect((await list(APP)).items).toEqual([])
})

it('refuses text that holds a credential and does not repeat it', async () => {
  const secret = `ghp_${'a1B2'.repeat(9)}`
  picked({ excerpt: { text: `export TOKEN=${secret}`, shortened: false } }, HANDLE)
  for (const input of [{ keepText: true }, { title: secret }, { purpose: secret }]) {
    const refused = await save(input)
    expect(refused).toMatchObject({ ok: false, code: 'credentials_refused' })
    expect(JSON.stringify(refused)).not.toContain(secret)
  }
  expect((await list(APP)).items).toEqual([])
})

it('opens a saved source through its owner only while that owner still has it', async () => {
  picked({}, HANDLE)
  const chat = entryOf(await save()).entry
  host.requests.send.mockResolvedValue({
    available: true,
    result: { state: 'found', title: 'Cache', revision: null }
  })
  picked({ source: issue })
  const record = entryOf(await save()).entry
  const open = (id: string) => call('resources.open', { projectKey: APP, id })
  expect(await open(chat.id)).toMatchObject({ value: { opened: true, state: 'available' } })
  expect(await open(record.id)).toMatchObject({ value: { opened: true } })
  expect(host.captures.open.mock.calls).toEqual([
    [{ projectKey: APP, source: { kind: 'handle', handle: HANDLE } }],
    [{ projectKey: APP, source: issue }]
  ])

  host.captures.open.mockClear().mockResolvedValue({ result: 'missing' })
  expect(await open(chat.id)).toMatchObject({ value: { opened: false, state: 'missing' } })
  host.requests.send.mockResolvedValue({ available: true, result: { state: 'missing' } })
  expect(await open(record.id)).toMatchObject({ ok: false, code: 'source_missing' })
  expect(host.captures.open).toHaveBeenCalledOnce()
})

it('lets a paired device see what was saved, but not where it leads or how to save', async () => {
  picked({}, HANDLE)
  await save()
  const { items } = await list(APP, {}, PAIRED)
  expect(items).toMatchObject([{ source: { kind: 'chat', name: 'Why the runner is slow' } }])
  expect(JSON.stringify(items)).not.toContain(HANDLE)
  host.captures.confirm.mockClear()
  expect(await call('captures.save', request(), PAIRED)).toMatchObject({ ok: false })
  expect(await call('captures.review', { projectKey: APP, captureId }, PAIRED)).toMatchObject({
    ok: false
  })
  expect(host.captures.confirm).not.toHaveBeenCalled()
  host.approved = [NOTES]
  await expect(save()).rejects.toThrow('scope_denied')
})
