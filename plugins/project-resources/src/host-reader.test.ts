import type { Invocation } from '@quirky/plugin-sdk'
import { expect, it } from 'vitest'
import { z } from 'zod'
import {
  APP,
  DESKTOP,
  entryOf,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  prepareResourceCommands,
  TWIN
} from './fixtures/command-caller'
import { HIDDEN, seedSearchFixture } from './fixtures/search-fixture'
import { hostReader } from './host-reader'

const okSchema = z.object({ ok: z.literal(true), value: z.unknown() })
const pageSchema = z.looseObject({
  project: z.string(),
  items: z.array(z.looseObject({ id: z.string(), title: z.string() })),
  total: z.number(),
  nextCursor: z.string().nullable()
})

const mac = prepareResourceCommands()
const server = prepareResourceCommands()
const { host, call, save } = mac

const phoneOf = (projectKey: string): Invocation => ({ ...PAIRED, projectKeys: [projectKey] })
const ask = async (name: string, input: object, caller = PAIRED, on = mac) =>
  hostReader[`provide.resources.${name}`]!(on.context(caller), input, () => {})
const summaries = async (input: object, caller = PAIRED, on = mac) =>
  pageSchema.parse(okSchema.parse(await ask('summaries', input, caller, on)).value)

async function everyPage<T extends { items: { id: string }[]; nextCursor: string | null }>(
  read: (cursor: object) => Promise<T>
) {
  const pages = [await read({})]
  for (let cursor = pages[0]!.nextCursor; cursor; cursor = pages.at(-1)!.nextCursor) {
    pages.push(await read({ cursor }))
  }
  return { pages, ids: pages.flatMap(({ items }) => items.map(({ id }) => id)) }
}

it('shows a phone, a paired panel and the desktop the same rows of a project and a folder on two hosts', async () => {
  const seen: string[] = []
  for (const [name, on] of Object.entries({ mac, server })) {
    const found = seedSearchFixture(on.host.directory, name)
    for (const [projectKey, count] of [
      [APP, 1000],
      [NOTES, 500]
    ] as const) {
      const phone = phoneOf(projectKey)
      const desktop = await everyPage((at) => on.list(projectKey, { limit: 100, ...at }))
      const panel = await everyPage((at) => on.list(projectKey, { limit: 100, ...at }, phone))
      const native = await everyPage((at) => summaries(at, phone, on))
      expect(desktop.ids).toHaveLength(count)
      expect(panel.ids).toEqual(desktop.ids)
      expect(native.ids).toEqual(desktop.ids)
      expect(new Set(native.pages.map(({ total }) => total))).toEqual(new Set([count]))
      expect(JSON.stringify([panel.pages, native.pages])).not.toContain(HIDDEN)

      const matches = await everyPage((at) => summaries({ query: 'runner', ...at }, phone, on))
      expect(matches.ids).toEqual(found.filter((id) => desktop.ids.includes(id)))
      seen.push(...native.ids)
    }
  }
  // Both hosts save the same links under the same names, and no row of one stands for the other's.
  expect(new Set(seen).size).toBe(3000)
  const other = await ask('detail', { id: seen[0] }, PAIRED, server)
  expect(other).toMatchObject({ ok: false, code: 'not_found' })
}, 60_000)

it('leaves nothing of a removed or a refused resource, not even in a count', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  await save(APP, `${PAGE}/kept`, 'Kept')
  const hidden = await save(TWIN, `${PAGE}/hidden`, 'Unannounced')
  expect(await ask('detail', { id: entry.id })).toMatchObject({ ok: true, value: { url: PAGE } })

  await call('resources.unlink', {
    projectKey: APP,
    operationId: nextOperation(),
    id: entry.id,
    expectedRevision: 1
  })
  const removed = await ask('detail', { id: entry.id })
  expect(removed).toMatchObject({ ok: false, code: 'not_found' })
  expect(await ask('detail', { id: hidden.entry.id })).toEqual(removed)
  expect(await summaries({})).toMatchObject({ total: 1, items: [{ title: 'Kept' }] })
  for (const { id } of [entry, hidden.entry]) {
    expect(await summaries({ query: `quirky://resources/${id}` })).toMatchObject({
      total: 0,
      items: []
    })
  }

  host.approved = [TWIN]
  await expect(ask('summaries', {})).rejects.toThrow(/^scope_denied$/)
  await expect(ask('detail', { id: entry.id })).rejects.toThrow(/^scope_denied$/)
})

it('keeps host paths that someone wrote down from every paired reader', async () => {
  const { entry } = entryOf(
    await call('resources.save', {
      projectKey: APP,
      operationId: nextOperation(),
      target: { kind: 'snippet', text: 'The log is in /Users/sam/private/run.log since Monday' },
      label: 'Where the log is'
    })
  )
  await call('home.note', {
    projectKey: APP,
    operationId: nextOperation(),
    expectedRevision: 1,
    lastOutcome: 'Moved to /Users/sam/private/next',
    nextStep: null
  })
  const readings = (caller: Invocation) => [
    ask('summaries', {}, caller),
    ask('summaries', { query: 'private' }, caller),
    ask('detail', { id: entry.id }, caller),
    call('resources.list', { projectKey: APP }, caller),
    call('home.read', { projectKey: APP }, caller),
    call('resources.search', { query: 'log' }, caller)
  ]
  const paired = JSON.stringify(await Promise.all(readings(PAIRED)))
  expect(paired).toContain('The log is in [redacted-path] since Monday')
  expect(paired).toContain('Moved to [redacted-path]')
  expect(paired).not.toContain('/Users/')
  const owner = { ...DESKTOP, projectKeys: [APP] }
  expect(JSON.stringify(await Promise.all(readings(owner)))).toContain('/Users/sam/private/run.log')
})

it('answers only the app itself, about one project at a time', async () => {
  const refused: Invocation[] = [
    { ...PAIRED, kind: 'plugin' },
    { ...PAIRED, kind: 'avatar' },
    { ...PAIRED, kind: 'local-cli' },
    { ...PAIRED, projectKeys: [] },
    { ...PAIRED, projectKeys: [APP, NOTES] }
  ]
  for (const caller of refused) {
    await expect(ask('summaries', {}, caller)).rejects.toThrow(/^scope_denied$/)
  }
})
