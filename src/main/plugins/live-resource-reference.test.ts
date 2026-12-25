import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { BUILD_RESOURCE_DECLARATION } from '../../packages/plugin-sdk/live-resources-fixtures'
import { resourceCommands } from '../../../plugins/project-resources/src/resource-commands'
import { resourceEntrySchema } from '../../../plugins/project-resources/src/resource-entry'
import {
  BUILD,
  FOLDER,
  HANDLER,
  liveResourceHost,
  opened,
  PROJECT,
  providerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'

const manifestSchema = z.looseObject({
  requires: z.record(z.string(), z.number()),
  capabilities: z.array(z.looseObject({ kind: z.string() })),
  contributes: z.looseObject({})
})

/** The shipped manifest, but declaring that it reads builds. */
function readingBuilds(path: string) {
  const file = new URL(`../../../${path}/quirky-plugin.json`, import.meta.url)
  const text = readFileSync(file, 'utf8').replace('__FIRST_V2_HOST__', '2.0.0')
  const manifest = manifestSchema.parse(JSON.parse(text))
  const reading = 'liveResources:read'
  return {
    ...manifest,
    requires: { ...manifest.requires, liveResources: 1 },
    capabilities: [
      ...manifest.capabilities.filter(({ kind }) => kind !== reading),
      { kind: reading }
    ],
    contributes: {
      ...manifest.contributes,
      liveResourceReads: [{ pluginKey: BUILD.provider, type: BUILD.type, schemas: [1, 2] }]
    }
  }
}

const consumers = ['quirky.project-resources', 'lab.run-history']
const cancel = { name: 'builds.cancel', version: 1 }
const builds = (declaration: object = {}) => {
  const manifest = providerManifest({ consumers, ...declaration })
  return {
    ...manifest,
    requires: { ...manifest.requires, requests: 1 },
    contributes: {
      ...manifest.contributes,
      provides: [{ ...cancel, handler: 'builds.cancel', consumers }]
    }
  }
}

let directory: string
let host: LiveResourceHost
let resources: LiveResourceReader
let history: LiveResourceReader

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'live-reference-'))
  host = liveResourceHost()
  host.install(builds())
  resources = host.install(readingBuilds('plugins/project-resources'), [PROJECT, FOLDER])
  history = host.install(readingBuilds('examples/plugins/run-history'), [PROJECT])
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

const notNeeded = async () => {
  throw new Error('a live address needs no other host call')
}
const run = (command: string, input: object) =>
  resourceCommands[command](
    {
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          projects: [],
          repos: [],
          groups: [],
          folders: [],
          worktrees: [],
          detached: []
        })
      },
      profile: { directory: async () => ({ path: directory, generation: 'one' }) },
      fileReferences: {
        pick: notNeeded,
        inspect: notNeeded,
        open: notNeeded,
        cite: notNeeded,
        openCited: notNeeded
      },
      captures: { read: notNeeded, confirm: notNeeded, open: notNeeded },
      requests: { verify: notNeeded, send: notNeeded },
      liveResources: { open: notNeeded, subscribe: notNeeded, next: notNeeded, release: notNeeded },
      sourceSnapshots: { open: notNeeded, list: notNeeded, read: notNeeded, close: notNeeded },
      projectActivity: { sessions: notNeeded, decisions: notNeeded, open: notNeeded },
      resourceViews: { open: notNeeded },
      availability: { check: notNeeded },
      sessions: {
        agents: notNeeded,
        launch: notNeeded,
        receipt: notNeeded,
        draftLoop: notNeeded,
        loopStart: notNeeded,
        inspect: notNeeded
      },
      workspaceTabs: { find: notNeeded, open: notNeeded, startTerminal: notNeeded }
    },
    { projectKey: PROJECT, ...input },
    () => {}
  )

async function storedAddress() {
  const page = await run('resources.list', {})
  const { value } = z
    .object({ value: z.object({ items: z.array(resourceEntrySchema).length(1) }) })
    .parse(page)
  const [{ source }] = value.items
  if (source.kind !== 'live') {
    throw new Error(source.kind)
  }
  return source.address
}

/** Saves the address Run History was given, so both plugins hold the same reference. */
async function saveFromHistory() {
  const { address } = await opened(history)
  const saved = await run('resources.save', {
    operationId: 'operation-1',
    target: { kind: 'live', address }
  })
  expect(saved).toMatchObject({ ok: true, value: { status: 'saved' } })
  expect(await storedAddress()).toEqual(address)
  return address
}

it('opens one saved address from two plugins until either loses its own grant', async () => {
  const address = await saveFromHistory()
  const answers = [
    await opened(resources, { resource: await storedAddress() }),
    await opened(history, { resource: address })
  ]
  for (const frame of answers) {
    expect(frame).toMatchObject({ address, cursor: { schema: address.schema } })
  }

  host.grants['lab.run-history'] = [FOLDER]
  await expect(history.open({ resource: address })).rejects.toThrow('scope_denied')
  await expect(history.open({ resource: address, since: answers[1].cursor })).rejects.toThrow(
    'scope_denied'
  )
  expect(await opened(resources, { resource: address })).toMatchObject({ address })

  host.grants['lab.run-history'] = [PROJECT]
  host.grants['quirky.project-resources'] = [FOLDER]
  await expect(resources.open({ resource: address })).rejects.toThrow('scope_denied')
  expect(await opened(history, { resource: address })).toMatchObject({ address })
  expect(await storedAddress()).toEqual(address)
})

it('gives a reader no way to act on what it can read', async () => {
  const address = await saveFromHistory()
  for (const reader of [resources, history]) {
    await opened(reader, { resource: address })
    await expect(
      reader.call('requests.send', {
        pluginKey: BUILD.provider,
        projectKey: PROJECT,
        ...cancel,
        input: { address }
      })
    ).rejects.toThrow('scope_denied')
  }
  expect(new Set(host.calls.map(({ command }) => command))).toEqual(new Set([HANDLER]))
})

it('follows a saved address across a provider reload and a rename', async () => {
  const address = await saveFromHistory()
  const { cursor } = await opened(resources, { resource: address })
  host.source.epoch = 'e2'
  host.source.builds.set(BUILD.key, { title: 'Weekly', status: 'passed' })
  host.install({ ...builds(), name: 'Build service', version: '1.1.0' })

  const frame = await opened(resources, { resource: await storedAddress(), since: cursor })
  expect(frame).toMatchObject({
    kind: 'snapshot',
    reset: 'epoch_changed',
    address,
    records: [{ value: { title: 'Weekly' } }]
  })
})

it('never opens a different build that took over the name or the key', async () => {
  const address = await saveFromHistory()
  host.source.builds.delete(BUILD.key)
  host.source.builds.set('bld_2222', { title: 'Nightly', status: 'passed' })
  expect(await resources.open({ resource: address })).toEqual({
    status: 'unavailable',
    reason: 'missing'
  })

  host.source.builds.set(BUILD.key, { title: 'Unrelated', status: 'passed' })
  host.install(builds({ keyspace: 2 }))
  for (const reader of [resources, history]) {
    expect(await reader.open({ resource: address })).toEqual({
      status: 'unavailable',
      reason: 'replaced'
    })
  }
  expect(await storedAddress()).toEqual(address)
})

it('refuses a breaking schema change for both plugins and recovers with the version', async () => {
  const address = await saveFromHistory()
  host.install(builds({ versions: [{ schema: 3, fields: ['headline'] }] }))
  for (const reader of [resources, history]) {
    expect(await reader.open({ resource: address })).toEqual({
      status: 'unavailable',
      reason: 'unsupported_version'
    })
  }
  const [first] = BUILD_RESOURCE_DECLARATION.versions
  host.install(builds({ versions: [first] }))
  expect(await opened(resources, { resource: await storedAddress() })).toMatchObject({
    address: { ...address, schema: 1 }
  })
})
