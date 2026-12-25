import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyResourceFrame, type ResourceView } from '../../packages/plugin-sdk/live-resources'
import {
  liveResourceNextResult,
  liveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import {
  BUILD,
  liveResourceHost,
  opened,
  OWNER,
  PROJECT,
  providerManifest,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'
import { followPaired, pairedLink, V1_PAIRED } from './paired-resource-link.test-fixture'
import { LIVE_SUBSCRIPTION_LIMITS } from './plugin-live-subscriptions'

const DIGEST = { provider: 'lab.digest', type: 'digest', key: BUILD.key }
const BUILDS = 'lab.builds'
const SOURCES = [
  { id: 'build', pluginKey: BUILDS, type: 'build', schemas: [1, 2], fields: ['status', 'cost'] },
  { id: 'note', pluginKey: 'lab.digest', type: 'note', schemas: [1], fields: ['title'] }
]

const providing = { kind: 'liveResources:provide' }
const buildReads = { pluginKey: BUILDS, type: 'build', schemas: [1, 2] }

/** Joins another plugin's builds with notes of its own. */
function digestManifest({ reads = [buildReads], sources = SOURCES }: Digest = {}) {
  const base = readerManifest('digest')
  const consumers = ['lab.board', 'lab.rival', 'lab.mirror']
  const shared = { keyspace: 1, consumers }
  return {
    ...base,
    capabilities: [...base.capabilities, providing],
    contributes: {
      liveResourceReads: reads,
      liveResources: [
        {
          ...shared,
          type: 'digest',
          handler: 'digest.read',
          versions: [
            { schema: 1, fields: ['title', 'status', 'cost.micros', 'cost.currency'], paired: true }
          ],
          sources
        },
        {
          ...shared,
          type: 'note',
          handler: 'note.read',
          versions: [{ schema: 1, fields: ['title', 'status'], paired: true }]
        }
      ]
    }
  }
}
type Digest = { reads?: object[]; sources?: object[] }
const buildsFor = (consumers = ['lab.board', 'lab.digest']) => providerManifest({ consumers })

function boardManifest(id = 'board', types = ['build', 'note', 'digest']) {
  const reads = [
    buildReads,
    { pluginKey: 'lab.digest', type: 'note', schemas: [1] },
    { pluginKey: 'lab.digest', type: 'digest', schemas: [1] }
  ]
  return {
    ...readerManifest(id),
    contributes: { liveResourceReads: reads.filter(({ type }) => types.includes(type)) }
  }
}

let host: LiveResourceHost
let builds: LiveResourceReader
let digest: LiveResourceReader
let board: LiveResourceReader

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = liveResourceHost()
  host.hooks.derive = ({ sources: { build, note } }) => {
    const [found] = build && 'records' in build ? build.records : []
    const [noted] = note && 'records' in note ? note.records : []
    const { status, cost } = found?.value ?? {}
    const value = { ...(noted && { title: noted.value.title }), ...(found && { status, cost }) }
    return { records: [{ id: 'summary', value }], missing: [] }
  }
  builds = host.install(buildsFor())
  digest = host.install(digestManifest())
  board = host.install(boardManifest())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const subscribe = async (reader = board, key = DIGEST.key) =>
  liveResourceSubscribeResult.parse(
    await reader.call(
      'liveResources.subscribe',
      { projectKey: PROJECT, resource: { ...DIGEST, key } },
      OWNER
    )
  )

async function follow(reader = board) {
  const result = await subscribe(reader)
  if (result.status !== 'subscribed') {
    throw new Error(result.reason)
  }
  const { subscription } = result
  let view: ResourceView | null = null
  const next = async () => {
    const [answer] = await Promise.all([
      reader.call('liveResources.next', { projectKey: PROJECT, subscription, waitMs: 1_000 }),
      vi.advanceTimersByTimeAsync(1_000)
    ])
    return liveResourceNextResult.parse(answer)
  }
  return {
    release: () => reader.call('liveResources.release', { projectKey: PROJECT, subscription }),
    /** The view that is left after every frame up to now. */
    async latest() {
      for (let answer = await next(); answer.status === 'frame'; answer = await next()) {
        const applied = applyResourceFrame(view, answer.frame, {
          resource: { ...DIGEST, projectKey: PROJECT },
          schemas: [1]
        })
        view = applied.status === 'updated' ? applied.view : null
      }
      return { summary: view?.records.get('summary'), coverage: view?.coverage, view }
    }
  }
}

const signal = (from: LiveResourceReader, type: string) =>
  from.call('liveResources.changed', { projectKey: PROJECT, type, key: BUILD.key })
const missing = (...fields: string[]) => ({ state: 'partial', missing: fields })

describe('another plugin’s data', () => {
  it('needs the right of both the reader and the deriving plugin', async () => {
    expect(await (await follow()).latest()).toMatchObject({
      summary: { title: 'Nightly', status: 'running', cost: { micros: 1200 } },
      coverage: { state: 'complete', missing: [] }
    })
    for (const consumers of [['lab.board'], ['lab.digest']]) {
      host.install(buildsFor(consumers))
      const { summary, coverage } = await (await follow()).latest()
      expect(summary).toEqual({ title: 'Nightly' })
      expect(coverage).toEqual(missing('status', 'cost'))
      expect(host.derivations.at(-1)?.request.sources.build).toEqual({ state: 'withheld' })
    }
  })

  it('goes on without a plugin that is switched off, and takes it back later', async () => {
    const reader = await follow()
    await reader.latest()
    host.uninstall(BUILDS)
    const without = await reader.latest()
    expect(without.summary).toEqual({ title: 'Nightly' })
    expect(without.coverage).toEqual(missing('status', 'cost'))
    expect(without.view?.health).toEqual({ state: 'degraded', reason: 'source_not_current' })

    host.source.set(BUILD.key, { title: 'Nightly', status: 'passed' })
    host.install(buildsFor())
    expect(await reader.latest()).toMatchObject({
      summary: { status: 'passed' },
      coverage: { state: 'complete' }
    })
  })

  it('drops what it showed once the project grant behind it goes', async () => {
    const reader = await follow()
    await reader.latest()
    host.grants[BUILDS] = []
    host.source.set(BUILD.key, { title: 'Nightly', status: 'secret' })
    host.reconcile()
    const { summary, coverage } = await reader.latest()
    expect(summary).toEqual({ title: 'Nightly' })
    expect(coverage).toEqual(missing('status', 'cost'))
  })

  it('refuses a summary that brings back a field whose source is withheld', async () => {
    host.install(buildsFor(['lab.digest']))
    host.hooks.derive = () => ({
      records: [{ id: 'summary', value: { title: 'Nightly', status: 'guessed-it' } }],
      missing: []
    })
    expect(await subscribe()).toEqual({ status: 'unavailable', reason: 'provider_failed' })
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('guessed-it')
  })

  it('keeps a source on the host that is not marked for paired devices', async () => {
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', JSON.stringify({ phone: { 'lab.board': [PROJECT] } }))
    const [build, note] = SOURCES
    host.install(providerManifest({ consumers: ['lab.board', 'lab.digest'], versions: V1_PAIRED }))
    host.install(digestManifest({ sources: [{ ...build, schemas: [2] }, note] }))
    const phone = pairedLink(host)
    const view = followPaired(phone, { resource: DIGEST, schemas: [1] })
    await vi.advanceTimersByTimeAsync(200)
    expect(view.last()).toMatchObject({ status: 'live' })
    expect(view.build()).toEqual({ title: 'Nightly' })
    expect(view.view()?.coverage).toEqual(missing('status', 'cost'))
    expect(JSON.stringify(phone.sent)).not.toMatch(/running|micros/)
    view.release()
    expect((await (await follow()).latest()).summary).toMatchObject({ status: 'running' })
  })

  it('refuses a reader that may read none of the sources, whether or not they exist', async () => {
    const rival = host.install(boardManifest('rival', ['digest']))
    await expect(subscribe(rival)).rejects.toThrow('scope_denied')
    await expect(subscribe(rival, 'bld_never')).rejects.toThrow('scope_denied')
    expect(host.derivations).toHaveLength(0)
  })
})

describe('bounds', () => {
  it('never follows a source that is derived itself, so two plugins can’t form a loop', async () => {
    const mirrorOf = (pluginKey: string, type: string) => ({
      id: 'mirror',
      pluginKey,
      type,
      schemas: [1],
      fields: ['status', 'cost']
    })
    const { contributes, ...mirror } = digestManifest({
      reads: [{ pluginKey: 'lab.digest', type: 'digest', schemas: [1] }],
      sources: [mirrorOf('lab.digest', 'digest')]
    })
    const [declared] = contributes.liveResources
    host.install({
      ...mirror,
      id: 'mirror',
      contributes: {
        ...contributes,
        liveResources: [{ ...declared, type: 'mirror', consumers: ['lab.digest', 'lab.board'] }]
      }
    })
    const mirrorReads = { pluginKey: 'lab.mirror', type: 'mirror', schemas: [1] }
    host.install(
      digestManifest({
        reads: [mirrorReads],
        sources: [mirrorOf('lab.mirror', 'mirror'), SOURCES[1]]
      })
    )
    const { contributes: reads, ...rest } = boardManifest()
    board = host.install({
      ...rest,
      contributes: { liveResourceReads: [...reads.liveResourceReads, mirrorReads] }
    })

    const { coverage } = await (await follow()).latest()
    expect(coverage).toEqual(missing('status', 'cost'))
    expect(host.calls.map(({ request }) => request.type)).toEqual(['note'])
    expect(host.derivations).toHaveLength(1)
    expect(host.derivations[0].request.sources.mirror).toEqual({ state: 'unavailable' })
  })

  it('shares one derivation between equal readers and joins a burst from both sources', async () => {
    const readers = [await follow(), await follow()]
    expect(host.derivations).toHaveLength(1)
    await Promise.all(readers.map(({ latest }) => latest()))
    for (let index = 0; index < 20; index += 1) {
      host.source.set(BUILD.key, { title: `note ${index}`, status: `run ${index}` })
      await signal(builds, 'build')
      await signal(digest, 'note')
    }
    for (const reader of readers) {
      expect(await reader.latest()).toMatchObject({
        summary: { title: 'note 19', status: 'run 19' }
      })
    }
    expect(host.derivations).toHaveLength(2)
    for (const { release } of readers) {
      await release()
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts the sources of every derived view against the reader’s limit', async () => {
    const perView = 1 + SOURCES.length
    const fitting = Math.floor(LIVE_SUBSCRIPTION_LIMITS.perReader / perView)
    const keys = Array.from({ length: fitting + 1 }, (_, index) => `bld_${index}`)
    keys.forEach((key) => host.source.set(key, { title: key, status: 'running' }))
    const results: Awaited<ReturnType<typeof subscribe>>[] = []
    for (const key of keys) {
      results.push(await subscribe(board, key))
    }
    expect(results.at(-1)).toEqual({ status: 'unavailable', reason: 'too_many_subscriptions' })
    const [first] = results
    if (first.status !== 'subscribed') {
      throw new Error(first.reason)
    }
    const { subscription } = first
    await board.call('liveResources.release', { projectKey: PROJECT, subscription })
    expect(await subscribe(board, keys.at(-1))).toMatchObject({ status: 'subscribed' })
  })
})

it('answers a single read from fresh sources, without continuing an earlier cursor', async () => {
  const { cursor } = await opened(board, { resource: DIGEST })
  host.source.set(BUILD.key, { title: 'Nightly', status: 'passed' })
  const again = await opened(board, { resource: DIGEST, since: cursor })
  expect(again).toMatchObject({
    kind: 'snapshot',
    reset: 'epoch_changed',
    records: [{ value: { status: 'passed' } }]
  })
  expect(again.cursor.epoch).not.toBe(cursor.epoch)
  expect(vi.getTimerCount()).toBe(0)
})
