import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  applyResourceFrame,
  resolveResourceResume,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import {
  BUILD_RESOURCE_DECLARATION,
  SAVED_BUILD_ADDRESS
} from '../../packages/plugin-sdk/live-resources-fixtures'
import { resolveJournalResume } from '../native-chat/agent-session-journal/journal-cursor'
import {
  BUILD,
  FOLDER,
  HANDLER,
  liveResourceHost,
  opened,
  PROJECT,
  providerManifest,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'
import { LIVE_RESOURCE_READ_TTL_MS } from './plugin-live-resources'

let host: LiveResourceHost
let board: LiveResourceReader

beforeEach(() => {
  host = liveResourceHost()
  host.install(providerManifest())
  board = host.install(readerManifest())
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const apply = (held: ResourceView | null, frame: unknown, projectKey = PROJECT) => {
  const result = applyResourceFrame(held, frame, {
    resource: { ...BUILD, projectKey },
    schemas: [1, 2]
  })
  if (result.status !== 'updated') {
    throw new Error(result.reason)
  }
  return result.view
}

it.each([PROJECT, FOLDER])('reads and then continues a resource of %s', async (projectKey) => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000 })
  const first = apply(null, await opened(board, { projectKey }), projectKey)
  expect(first).toMatchObject({
    address: { ...BUILD, version: 1, hostId: 'local', projectKey, keyspace: 1, schema: 2 },
    expiresAt: 1_000 + LIVE_RESOURCE_READ_TTL_MS
  })
  host.source.set(BUILD.key, { title: 'Nightly', status: 'passed' })
  const change = await opened(board, { projectKey, since: first.cursor })
  expect(change).toMatchObject({ kind: 'change', base: 1 })
  expect(apply(first, change, projectKey).records.get('summary')).toMatchObject({
    status: 'passed'
  })
  expect(host.calls).toMatchObject(
    Array.from({ length: 2 }, () => ({
      command: HANDLER,
      invocation: { kind: 'plugin', subject: 'lab.board', projectKeys: [projectKey] }
    }))
  )
})

it('answers each reader in the newest version both sides know', async () => {
  const rival = host.install(readerManifest('rival', [1]))
  expect(apply(null, await opened(rival)).records.get('summary')).toEqual({
    title: 'Nightly',
    status: 'running'
  })
  expect(apply(null, await opened(board)).records.get('summary')).toHaveProperty('cost')
})

it('starts over instead of continuing a view of another schema version', async () => {
  const saved = { ...SAVED_BUILD_ADDRESS, projectKey: PROJECT }
  const held = apply(null, await opened(board, { resource: saved }))
  expect(held.cursor.schema).toBe(1)
  const [, second] = BUILD_RESOURCE_DECLARATION.versions
  host.install(providerManifest({ versions: [second] }))
  const frame = await opened(board, { resource: saved, since: held.cursor })
  expect(host.calls.at(-1)?.request.since).toBeNull()
  expect(frame).toMatchObject({ kind: 'snapshot', reset: 'schema_changed' })
  expect(apply(held, frame).cursor.schema).toBe(2)
})

it.each([
  ['a type it did not declare', { resource: { ...BUILD, type: 'release' } }],
  ['a plugin it did not declare', { resource: { ...BUILD, provider: 'lab.other' } }],
  ['a project it was not given', { projectKey: 'project:other' }],
  ['a project its provider was not given', { projectKey: 'project:board-only' }],
  [
    'an address saved in another project',
    { projectKey: FOLDER, resource: { ...SAVED_BUILD_ADDRESS, projectKey: PROJECT } }
  ]
])('refuses %s before the provider runs', async (_name, input) => {
  board = host.install(readerManifest(), [PROJECT, FOLDER, 'project:board-only'])
  await expect(board.open(input)).rejects.toThrow('scope_denied')
  expect(host.calls).toEqual([])
})

it('refuses a reader that the provider did not name', async () => {
  const stranger = host.install(readerManifest('stranger'))
  await expect(stranger.open()).rejects.toThrow('scope_denied')
  expect(host.calls).toEqual([])
})

const address = { ...SAVED_BUILD_ADDRESS, projectKey: PROJECT }
it.each([
  ['wrong_host', { resource: { ...address, hostId: 'ssh:build-box' } }],
  ['unsupported_version', { resource: { ...address, version: 2, region: 'eu' } }],
  ['replaced', { resource: { ...address, keyspace: 2 } }],
  ['not_provided', { resource: { ...BUILD, type: 'deploy' } }],
  ['missing', { resource: { ...BUILD, key: 'bld_0000' } }]
])('says %s without opening anything else', async (reason, input) => {
  expect(await board.open(input)).toEqual({ status: 'unavailable', reason })
})

it('says when no version is shared, and when the provider is off or gone', async () => {
  const newer = host.install(readerManifest('rival', [3]))
  expect(await newer.open()).toEqual({ status: 'unavailable', reason: 'unsupported_version' })
  host.denied.add('lab.builds')
  expect(await board.open()).toEqual({ status: 'unavailable', reason: 'not_enabled' })
  host.denied.clear()
  host.uninstall('lab.builds')
  expect(await board.open()).toEqual({ status: 'unavailable', reason: 'not_enabled' })
  expect(host.calls).toEqual([])
})

it.each([
  ['the reader loses the project', () => (host.grants['lab.board'] = [FOLDER]), 'scope_denied'],
  ['the provider loses the project', () => (host.grants['lab.builds'] = [FOLDER]), 'scope_denied'],
  ['the provider reloads', () => host.install(providerManifest()), 'stale_generation'],
  ['the provider is turned off', () => host.denied.add('lab.builds'), 'stale_generation'],
  ['the reader is turned off', () => host.denied.add('lab.board'), 'stale_generation']
])('drops an answer when %s while it is being read', async (_name, change, error) => {
  host.hooks.answer = (request) => {
    change()
    return host.source.answer(request)
  }
  await expect(board.open()).rejects.toThrow(error)
  expect(host.calls).toHaveLength(1)
})

it('removes the capability as soon as a reload stops declaring it', async () => {
  const { cursor } = await opened(board)
  host.install({
    ...providerManifest(),
    requires: { commands: 1, projects: 1, invocation: 1 },
    capabilities: [{ kind: 'projects:read' }],
    contributes: {}
  })
  expect(await board.open({ since: cursor })).toEqual({
    status: 'unavailable',
    reason: 'not_provided'
  })
})

it('never repeats what a failing provider said', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const secret = '/Users/ada/service/.env'
  const failures = [
    () => {
      throw new Error(`ENOENT ${secret}`)
    },
    () => ({ ...host.source.answer(request), error: secret }),
    () => ({ ...host.source.answer(request), records: [{ id: 'summary', value: { secret } }] })
  ]
  const request = { type: 'build', key: BUILD.key, schema: 2, since: null }
  for (const answer of failures) {
    host.hooks.answer = answer
    expect(await board.open()).toEqual({ status: 'unavailable', reason: 'provider_failed' })
  }
  expect(warn.mock.calls.map(([line]) => String(line).split(': ').at(-1))).toEqual([
    'handler_failed',
    'malformed',
    'undeclared_field'
  ])
  expect(JSON.stringify(warn.mock.calls)).not.toContain('ada')
})

it('resumes by the same rules as the host journal', () => {
  const range = { epoch: 'e1', lastSequence: 9, oldestSequence: 5 }
  for (const cursor of [
    { epoch: 'e2', sequence: 9 },
    ...[0, 3, 4, 5, 9, 10].map((sequence) => ({ epoch: 'e1', sequence }))
  ]) {
    const journal = resolveJournalResume(range, cursor)
    const { epoch, sequence: revision } = cursor
    expect(
      resolveResourceResume({ epoch: 'e1', revision: 9, oldestRevision: 5 }, { epoch, revision })
    ).toEqual(journal.ok ? { ok: true, afterRevision: journal.afterSequence } : journal)
  }
})
