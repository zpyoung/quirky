import type { Invocation } from '@quirky/plugin-sdk'
import { frozenInputFound } from '@quirky/plugin-sdk/handoff'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  APP,
  DESKTOP,
  nextOperation,
  NOTES,
  PAIRED,
  prepareResourceCommands,
  TWIN
} from './fixtures/command-caller'
import { SourceTree } from './fixtures/source-tree'
import { sha256 } from './frozen-input'
import { frozenInputProvider } from './frozen-input-provider'
import { storesOf } from './project-stores'
import type { ResourceSource } from './resource-entry'
import { openResourcesDb } from './store/resources-db'

const DAY = 24 * 60 * 60 * 1000
const AUTHORITY = 'a'.repeat(64)
const text = 'Keep the limit at 40.\nAsk before raising it.'
const loops: Invocation = { kind: 'desktop', subject: 'loops', projectKeys: [APP] }
const pipelines: Invocation = {
  kind: 'plugin',
  subject: 'quirky.pipelines',
  authority: AUTHORITY,
  projectKeys: [APP]
}
const loop = { kind: 'loop', placeId: 'loop-1', name: 'Nightly review' }
const run = { kind: 'pipeline-run', placeId: 'run-14', name: 'Raise the limit' }

const { host, context, call } = prepareResourceCommands()
beforeEach(() => {
  host.requests.verify
    .mockReset()
    .mockImplementation(
      async ({ consumer, projectKey, name, version, authority }) =>
        consumer === 'quirky.pipelines' &&
        projectKey === APP &&
        ['inputs.open', 'inputs.list'].includes(name) &&
        version === 1 &&
        authority === AUTHORITY
    )
})

const refSchema = z.object({ id: z.string(), revision: z.string(), digest: z.string() })
type Ref = z.infer<typeof refSchema>
const savedSchema = z.object({ value: z.object({ copy: refSchema }) })
const okSchema = z.object({ ok: z.literal(true), value: z.looseObject({ status: z.string() }) })
const pageSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    items: z.array(z.looseObject({ id: z.string() })),
    total: z.number(),
    nextCursor: z.string().nullable()
  })
})

const ask = (route: 'open' | 'list', input: object, caller: Invocation = loops) =>
  frozenInputProvider[`provide.inputs.${route}`]!(context(caller), input, () => {})
const open = ({ id, revision, digest }: Ref, use = loop, caller?: Invocation) =>
  ask('open', { id, revision, digest, use }, caller)
const statusOf = async (ref: Ref, caller?: Invocation) =>
  okSchema.parse(await open(ref, loop, caller)).value.status
const page = async (input: object = {}, caller?: Invocation) =>
  pageSchema.parse(await ask('list', input, caller)).value
const saved = () => call('inputs.list', { projectKey: APP })

function seed(source: ResourceSource): string {
  const db = openResourcesDb(host.directory)
  try {
    const provenance = { savedFrom: 'desktop' as const }
    return storesOf(db, APP).resources.save({
      source,
      label: null,
      provenance,
      visibility: 'agents'
    }).subjectId
  } finally {
    db.close()
  }
}
const snippet = (name: string, contents = text) =>
  seed({ kind: 'snippet', identity: JSON.stringify([name]), name, text: contents })
const copyOf = async (id: string, more: object = {}): Promise<Ref> => {
  const input = { projectKey: APP, operationId: nextOperation(), id, expectedBindingRevision: 1 }
  return savedSchema.parse(await call('inputs.freeze', { ...input, ...more })).value.copy
}
const share = (id: string, expectedRevision: number, visibility: string) =>
  call('resources.share', {
    projectKey: APP,
    operationId: nextOperation(),
    id,
    expectedRevision,
    visibility
  })

it('gives a loop and a pipeline run the same approved text, and notes who opened it', async () => {
  const ref = await copyOf(snippet('Limits'))
  const handoffRef = { ...ref, provider: 'quirky.project-resources', required: true }
  const longName = `${'Nightly '.repeat(40)}\nreview`
  for (const answer of [
    await open(ref, { ...loop, name: longName }),
    await open(ref, run, pipelines),
    await open(ref, run, pipelines)
  ]) {
    expect(frozenInputFound(handoffRef, answer, sha256)).toMatchObject({
      grant: 'active',
      problem: null,
      digest: ref.digest,
      text,
      label: 'Text snippet'
    })
  }
  expect(await saved()).toMatchObject({
    value: {
      items: [
        {
          usedBy: { loops: 1, runs: 1 },
          uses: expect.arrayContaining([
            expect.objectContaining({
              consumer: 'quirky.host',
              placeId: 'loop-1',
              name: longName.slice(0, 199)
            }),
            expect.objectContaining({ consumer: 'quirky.pipelines', ...run })
          ])
        }
      ]
    }
  })
})

it('answers nobody but the app and a plugin that the host confirms, for one project', async () => {
  const ref = await copyOf(snippet('Limits'))
  const refused: Invocation[] = [
    { ...loops, kind: 'local-cli' },
    PAIRED,
    DESKTOP,
    { ...loops, projectKeys: [] },
    { ...pipelines, subject: 'lab.notes' },
    { ...pipelines, authority: undefined },
    { ...pipelines, projectKeys: [TWIN] }
  ]
  for (const caller of refused) {
    await expect(open(ref, loop, caller)).rejects.toThrow(/^scope_denied$/)
    await expect(ask('list', {}, caller)).rejects.toThrow(/^scope_denied$/)
  }
  expect(await saved()).toMatchObject({ value: { items: [{ uses: [] }] } })

  // Known here, but not in the project that asks.
  expect(await statusOf(ref, { ...loops, projectKeys: [NOTES] })).toBe('missing')
  expect(await page({}, { ...loops, projectKeys: [NOTES] })).toMatchObject({ items: [], total: 0 })
  host.approved = [NOTES]
  await expect(open(ref)).rejects.toThrow(/^scope_denied$/)
  await expect(ask('list', {})).rejects.toThrow(/^scope_denied$/)
})

it('opens a copy only as it was approved, and says why it does not', async () => {
  const ref = await copyOf(snippet('Limits'))
  expect(await open({ ...ref, revision: `${ref.revision}0` })).toEqual({
    ok: true,
    value: { status: 'mismatch' }
  })
  expect(await statusOf({ ...ref, digest: sha256(text) })).toBe('mismatch')
  expect(await statusOf({ ...ref, id: 'inp_unknown' })).toBe('missing')
  expect(await ask('open', { ...ref, use: { ...loop, kind: 'chat' } })).toMatchObject({
    ok: false,
    code: 'invalid_argument'
  })
  await call('inputs.delete', { projectKey: APP, operationId: nextOperation(), id: ref.id })
  expect(await open(ref)).toEqual({ ok: true, value: { status: 'deleted' } })
  expect(await saved()).toMatchObject({ value: { items: [{ uses: [] }] } })
})

it('never allows a copy again after it was withdrawn in either way', async () => {
  const id = snippet('Limits')
  const first = await copyOf(id)
  await share(id, 1, 'people')
  expect(await statusOf(first)).toBe('withdrawn')
  await share(id, 2, 'agents')
  expect(await statusOf(first)).toBe('withdrawn')

  const second = await copyOf(id)
  expect(await statusOf(second)).toBe('ok')
  host.approved = [TWIN]
  await expect(open(second)).rejects.toThrow(/^scope_denied$/)
  host.approved = [APP]
  host.withdrawals = { [APP]: 1 }
  expect(await statusOf(second)).toBe('withdrawn')
  expect(await page()).toMatchObject({ items: [], total: 0 })
})

it('erases an unused copy after its last day, and keeps one that is still opened', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) })
  const unused = await copyOf(snippet('Unused'))
  const used = await copyOf(snippet('Limits'))
  vi.setSystemTime(Date.now() + 60 * DAY)
  expect(await statusOf(used)).toBe('ok')
  vi.setSystemTime(Date.now() + 30 * DAY)
  expect(await statusOf(unused)).toBe('expired')
  expect(await statusOf(used)).toBe('ok')
  expect((await page()).items.map(({ id }) => id)).toEqual([used.id])

  const db = new DatabaseSync(join(host.directory, 'project-resources.db'))
  try {
    const rows = db.prepare('SELECT id, body FROM frozen_inputs WHERE body IS NOT NULL').all()
    expect(rows.map(({ id }) => id)).toEqual([used.id])
  } finally {
    db.close()
  }
})

it('waits for no other writer when it was opened a moment ago', async () => {
  const ref = await copyOf(snippet('Limits'))
  await open(ref)
  const writer = new DatabaseSync(join(host.directory, 'project-resources.db'))
  try {
    writer.exec('BEGIN IMMEDIATE')
    expect(await statusOf(ref)).toBe('ok')
  } finally {
    writer.close()
  }
})

it('lists what can be chosen page by page, without the text or where it is on this computer', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) })
  const path = 'docs/limits.md'
  const tree = new SourceTree().commit({ [path]: 'Limit: 40\n' })
  tree.files.set(path, 'Limit: 50\n')
  host.snapshots.open.mockImplementation(tree.snapshots.open)
  host.snapshots.list.mockImplementation(tree.snapshots.list)
  host.snapshots.read.mockImplementation(tree.snapshots.read)
  const identity = JSON.stringify([path])
  const file = seed({ kind: 'project-path', identity, name: path, path, item: 'file' })
  const workspaceId = 'worktree:repo-app::/work/app'
  const fromFile = await copyOf(file, { workspaceId })
  vi.setSystemTime(Date.now() + 1000)
  const deleted = await copyOf(snippet('Old limits', 'Limit: 30'))
  await call('inputs.delete', { projectKey: APP, operationId: nextOperation(), id: deleted.id })
  const latest = await copyOf(snippet('Limits'))

  const first = await page({ limit: 1 })
  expect(first).toMatchObject({ items: [latest], total: 2 })
  const rest = await page({ limit: 1, cursor: first.nextCursor }, pipelines)
  expect(rest).toEqual({
    items: [
      {
        ...fromFile,
        label: path,
        origin: {
          kind: 'project-path',
          workspace: 'app',
          lines: null,
          uncommitted: true,
          recordType: null
        },
        characters: '| Limit: 50\n| '.length,
        capturedAt: Date.UTC(2026, 0, 1),
        expiresAt: Date.UTC(2026, 0, 1) + 90 * DAY
      }
    ],
    total: 2,
    nextCursor: null
  })
  host.worktrees = []
  expect(await page({ limit: 1, cursor: first.nextCursor })).toMatchObject({
    items: [{ origin: { workspace: null } }]
  })
})
