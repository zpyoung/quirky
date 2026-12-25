import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { runAgentTool } from '../../../examples/plugins/run-history/src/agent-tools'
import { resolveViewReference } from '../../../examples/plugins/run-history/src/saved-view-references'
import {
  PROJECT,
  RUN,
  STARTED_AT
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import {
  composeResourceView,
  type ResourceViewDisplay
} from '../../packages/plugin-sdk/resource-view-composition'
import type { ResourceViewReading } from '../../packages/plugin-sdk/resource-views'
import { PINNED_VIEW, RUN_COST_VIEW } from '../../packages/plugin-sdk/resource-views-fixtures'
import { toolResult } from '../../shared/plugins/plugin-tools'
import type { OpenedResourceView } from '../../shared/plugins/resource-view-review'
import { resourceViewMethods } from '../../shared/plugins/resource-views'
import { VIEW_DEFINITION_EXAMPLE } from '../../shared/view-spec/view-producer-examples'
import {
  DESKTOP,
  livePipelineHost,
  OTHER_PROJECT,
  PIPELINES,
  pipelinesFor,
  shippedManifest
} from './live-pipeline-host.test-fixture'
import { readerManifest, type LiveResourceReader } from './live-resource-host.test-fixture'
import type { ResourceViewOwner } from './resource-view-reviews'

const HISTORY = 'lab.run-history'
const HOME = 'quirky.project-resources'
const AGENT = { ...DESKTOP, kind: 'local-cli' as const, subject: 'local' }
const CHAT = { sessionId: 'chat-1', workspaceId: 'repo-p1::/srv/private/checkout' }
const COST = '1200000'
const WORDS: ResourceViewDisplay['words'] = {
  missing: '(gone)',
  sample: '(sample)',
  yes: 'yes',
  no: 'no',
  hiddenRows: String
}
const owner: ResourceViewOwner = { kind: 'desktop' }
const phone: ResourceViewOwner = {
  kind: 'paired',
  device: { deviceId: 'phone', credentialRevision: 1, isCurrent: () => true }
}
const here = { projectKey: PROJECT }

let directory: string
let live: ReturnType<typeof livePipelineHost>
let history: LiveResourceReader
let closed: string[]

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'resource-views-'))
  vi.useFakeTimers({ now: STARTED_AT })
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', JSON.stringify({ phone: { [HISTORY]: [PROJECT] } }))
  closed = []
  live = livePipelineHost({
    directory,
    publishResourceViewCard: async (_chat, { viewId }) => ({
      close: async () => {
        closed.push(viewId)
      }
    })
  })
  const { current } = live.host.identities
  live.host.identities.current = {
    ...current,
    projects: current.projects.map((project) =>
      project.id === 'p1' ? { ...project, sourceRepoIds: ['repo-p1'] } : project
    ),
    worktrees: [{ id: CHAT.workspaceId, repoId: 'repo-p1', projectId: 'p1' }]
  }
  history = live.host.install(shippedManifest('examples/plugins/run-history'), [PROJECT])
  live.recorded.review('c0ffee12'.repeat(5))
  live.recorded.archive()
  live.recorded.usage(COST, 1)
})
afterEach(async () => {
  live.recorded.store.close()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

const reviews = () => live.host.workflows.liveResources.views.reviews
const definition = { ...RUN_COST_VIEW, sources: [{ ...RUN_COST_VIEW.sources[0], key: RUN }] }

const [previewed, listed, read] = resourceViewMethods

/** The shipped example's tools, with the real host behind the worker's calls. */
async function agentCalls(name: string, input: object = {}) {
  const ask = (method: string, params: object) =>
    history.call(method, params, AGENT, undefined, CHAT)
  const context = {
    liveResources: { open: vi.fn() },
    resourceCatalog: { list: vi.fn(), describe: vi.fn(), read: vi.fn() },
    resourceViews: {
      preview: async (params: object) => previewed.result.parse(await ask(previewed.name, params)),
      list: async (params: object) => listed.result.parse(await ask(listed.name, params))
    }
  }
  const request = { method: 'call', projectKey: PROJECT, name, input }
  return toolResult.parse(await runAgentTool(context, PROJECT, request))
}

/** Proposes a view as an agent and gives its ID. */
async function propose(input: object = { definition }): Promise<string> {
  const answer = await agentCalls('resource_view_preview', input)
  return z.object({ value: z.object({ viewId: z.string() }) }).parse(answer).value.viewId
}

async function openFor(who: ResourceViewOwner, viewId: string, proposal = false) {
  const answer = await reviews().open(who, here, { viewId, proposal })
  if (answer.status !== 'open') {
    throw new Error(answer.reason)
  }
  return answer
}

async function decide(viewId: string, decision: 'save' | 'decline') {
  const { review } = await openFor(owner, viewId, true)
  return reviews().decide(owner, here, { viewId, token: review?.token ?? '', decision })
}

async function saved(): Promise<string> {
  const viewId = await propose()
  expect(await decide(viewId, 'save')).toEqual({ status: 'saved', revision: 1 })
  return viewId
}

const pluginCaller = z.object({
  kind: z.literal('plugin'),
  subject: z.string(),
  authority: z.string(),
  projectKeys: z.array(z.string())
})
const kept = () => readFile(join(directory, 'resource-views.json'), 'utf8')
/** Everything that a person would read. */
const shown = (view: ResourceViewReading) =>
  JSON.stringify(composeResourceView(view, { locale: 'en-US', timeZone: 'UTC', words: WORDS }))

describe('a cost and progress view of one run', () => {
  it('keeps only what the owner approved, and shows it on the phone under the rights of today', async () => {
    const first = await propose()
    const proposal = await openFor(owner, first, true)
    expect(proposal).toMatchObject({
      revision: null,
      sources: [{ provider: PIPELINES, key: RUN, state: 'current', withheld: [] }],
      review: { canSave: true, revises: null }
    })
    expect(shown(proposal)).toContain('2 / 2')
    expect(shown(proposal)).toContain('$1.20')
    expect(await decide(first, 'decline')).toEqual({ status: 'declined' })
    expect(closed).toEqual([first])
    await expect(kept()).rejects.toThrow('ENOENT')
    expect(await agentCalls('resource_views_list')).toMatchObject({ value: { views: [] } })

    const viewId = await saved()
    expect(closed).toEqual([first])
    expect(await kept()).toContain(RUN)
    expect(await kept()).not.toMatch(new RegExp(`${COST}|"verified"|Build|private|${first}`))

    const onPhone = await openFor(phone, viewId)
    expect(onPhone).toMatchObject({ revision: 1, review: null, pluginName: 'Run History' })
    expect(shown(onPhone)).toBe(shown(proposal))

    live.installPipelines({ ...shippedManifest('plugins/pipelines'), version: '99.0.0' })
    expect(shown(await openFor(phone, viewId))).toBe(shown(proposal))

    live.installPipelines(pipelinesFor({ 'run-cost': ['lab.nobody'] }))
    for (const who of [owner, phone]) {
      const withoutCost = await openFor(who, viewId)
      expect(withoutCost.sources[0]?.withheld).toEqual([
        'cost.micros',
        'cost.currency',
        'cost.quality'
      ])
      expect(shown(withoutCost)).toContain('2 / 2')
      expect(shown(withoutCost)).toContain('(gone)')
      expect(JSON.stringify(withoutCost)).not.toContain(COST)
    }
  })

  it('shows nothing from a provider whose schema the owner never approved', async () => {
    const viewId = await saved()
    const manifest = z
      .looseObject({
        contributes: z.looseObject({
          liveResources: z.array(
            z.looseObject({ type: z.string(), versions: z.array(z.looseObject({})) })
          )
        })
      })
      .parse(shippedManifest('plugins/pipelines'))
    live.installPipelines({
      ...manifest,
      contributes: {
        ...manifest.contributes,
        liveResources: manifest.contributes.liveResources.map((resource) =>
          resource.type === 'run-delivery'
            ? { ...resource, versions: resource.versions.map((v) => ({ ...v, schema: 2 })) }
            : resource
        )
      }
    })
    expect((await openFor(owner, viewId)).sources).toMatchObject([
      { state: 'unavailable', reason: 'unsupported_version', records: [] }
    ])
  })

  it('keeps the chat guide’s example, and shows no value from it once its provider is gone', async () => {
    const { definition: example } = VIEW_DEFINITION_EXAMPLE
    const sources = example.sources.map((source) => ({ ...source, key: RUN }))
    const viewId = await propose({ definition: { ...example, sources } })
    expect(await decide(viewId, 'save')).toEqual({ status: 'saved', revision: 1 })
    expect(shown(await openFor(phone, viewId))).toMatch(/2 \/ 2.*\$1\.20/)

    live.host.uninstall(PIPELINES)
    for (const who of [owner, phone]) {
      const withoutProvider = await openFor(who, viewId)
      expect(withoutProvider.sources).toMatchObject([
        { state: 'unavailable', reason: 'not_enabled', records: [] }
      ])
      expect(shown(withoutProvider)).not.toMatch(/2 \/ 2|\$1\.20/)
    }
  })

  it('marks a sample and reads nothing for it', async () => {
    const viewId = await propose({ definition, sample: true })
    const calls = live.host.calls.length
    const sample = await openFor(owner, viewId, true)
    expect(live.host.calls).toHaveLength(calls)
    expect(sample).toMatchObject({ isSample: true, sources: [{ records: [] }] })
    expect(shown(sample)).toContain('(sample)')
  })

  it('brings back an approved revision, and removes the view without touching what it read', async () => {
    const viewId = await saved()
    const run = live.recorded.runs.getRun(PROJECT, RUN)
    await propose({ definition: { ...definition, title: 'Cost only' }, revises: viewId })
    expect(await openFor(owner, viewId)).toMatchObject({ revision: 1 })
    expect(await decide(viewId, 'save')).toEqual({ status: 'saved', revision: 2 })
    expect(await reviews().change(owner, here, { viewId, revision: 1 })).toEqual({
      status: 'refused',
      reason: 'changed'
    })
    expect(await reviews().change(owner, here, { viewId, revision: 2, restore: 1 })).toEqual({
      status: 'restored',
      revision: 3
    })
    expect((await openFor(owner, viewId)).definition.title).toBe(definition.title)

    const grants = structuredClone(live.host.grants)
    expect(await reviews().change(phone, here, { viewId, revision: 3 })).toEqual({
      status: 'removed'
    })
    expect(await reviews().list(owner, here)).toEqual({ projectKey: PROJECT, views: [] })
    expect(live.recorded.runs.getRun(PROJECT, RUN)).toEqual(run)
    expect(live.host.grants).toEqual(grants)
    // The chat keeps its card, which says that the view is gone.
    expect(closed).toEqual([])
    await propose()
  })
})

describe('what an agent may not do', () => {
  it.each([
    ['another type', { type: 'run-secrets' }],
    ['another plugin', { provider: 'lab.payroll' }],
    ['a version that it does not read', { schema: 7 }]
  ])('refuses %s in the same words', async (_case, change) => {
    const [source] = definition.sources
    const answer = await agentCalls('resource_view_preview', {
      definition: { ...definition, sources: [{ ...source, ...change }] }
    })
    expect(answer).toMatchObject({
      ok: false,
      details: {
        problems: [{ path: 'sources.0', message: 'is not a resource that this task may use' }]
      }
    })
    expect(await reviews().list(owner, here)).toMatchObject({ views: [] })
  })

  it('refuses a field that was withdrawn, code and another project', async () => {
    live.installPipelines(pipelinesFor({ 'run-cost': ['lab.nobody'] }))
    expect(await agentCalls('resource_view_preview', { definition })).toMatchObject({
      details: { problems: [{ message: 'has no field cost.micros for this task' }, {}, {}] }
    })
    const script = { template: 'script', source: 'fetch("https://example.com")' }
    expect(
      await agentCalls('resource_view_preview', { definition: { ...definition, blocks: [script] } })
    ).toMatchObject({ ok: false, code: 'refused' })
    await expect(
      history.call('resourceViews.preview', { projectKey: OTHER_PROJECT, definition }, AGENT)
    ).rejects.toThrow('scope_denied')
  })

  it.each(['resourceViews.save', 'resourceViews.decide', 'resourceViews.remove'])(
    'has no %s',
    async (method) => {
      await expect(history.call(method, here, AGENT)).rejects.toThrow()
    }
  )
})

it('says that views can’t be read, and leaves their file alone', async () => {
  await writeFile(join(directory, 'resource-views.json'), 'cut off')
  const unreadable = { status: 'unavailable', reason: 'storage_unavailable' }
  expect(await reviews().list(owner, here)).toEqual(unreadable)
  expect(await reviews().open(owner, here, { viewId: 'view_1', proposal: false })).toEqual(
    unreadable
  )
  expect(await kept()).toBe('cut off')
})

describe('a review that no longer fits', () => {
  const tokenOf = async (viewId: string, who: ResourceViewOwner = owner) =>
    (await openFor(who, viewId, true)).review?.token ?? ''
  const save = (viewId: string, token: string, who: ResourceViewOwner = owner) =>
    reviews().decide(who, here, { viewId, token, decision: 'save' })
  const STALE = { status: 'refused', reason: 'stale_review' }

  it('refuses a token from before the rights, the proposal or the reviewer changed', async () => {
    const viewId = await propose()
    const token = await tokenOf(viewId)
    expect(await save(viewId, token, phone)).toEqual(STALE)
    expect(await save(viewId, `${token}x`)).toEqual(STALE)

    live.installPipelines(shippedManifest('plugins/pipelines'))
    expect(await save(viewId, token)).toEqual(STALE)
    expect(await save(viewId, await tokenOf(viewId))).toEqual({ status: 'saved', revision: 1 })
    expect(await save(viewId, token)).toEqual({ status: 'refused', reason: 'gone' })

    await propose({ definition, revises: viewId })
    const older = await tokenOf(viewId)
    await propose({ definition: { ...definition, title: 'Another' }, revises: viewId })
    expect(await save(viewId, older)).toEqual(STALE)
    expect((await openFor(owner, viewId)).revision).toBe(1)
  })

  it('refuses to save what is not permitted any more, and still lets the owner decline', async () => {
    const viewId = await propose()
    live.installPipelines(pipelinesFor({ 'run-cost': ['lab.nobody'] }))
    const opened: OpenedResourceView = await openFor(owner, viewId, true)
    expect(opened.review?.canSave).toBe(false)
    expect(await save(viewId, opened.review?.token ?? '')).toEqual({
      status: 'refused',
      reason: 'not_permitted'
    })
    expect(await decide(viewId, 'decline')).toEqual({ status: 'declined' })
  })

  it('hides everything from a device without the grant, and drops a proposal after a day', async () => {
    const viewId = await propose()
    const other: ResourceViewOwner = {
      kind: 'paired',
      device: { deviceId: 'tablet', credentialRevision: 1, isCurrent: () => true }
    }
    expect(await reviews().list(other, here)).toMatchObject({ views: [] })
    expect(await reviews().open(other, here, { viewId, proposal: true })).toMatchObject({
      reason: 'missing'
    })
    vi.setSystemTime(STARTED_AT + 24 * 60 * 60_000)
    expect(await reviews().list(owner, here)).toMatchObject({ views: [] })
    expect(closed).toEqual([viewId])
  })
})

describe('a view that another plugin pinned', () => {
  const homeManifest = {
    ...readerManifest('project-resources'),
    publisher: 'quirky',
    requires: { ...readerManifest().requires, resourceViews: 1 },
    contributes: {
      liveResourceReads: ['run-delivery', 'run-status', 'run-cost', 'run-verification'].map(
        (type) => ({ pluginKey: PIPELINES, type, schemas: [1] })
      )
    }
  }
  /** The consumer's side: it holds the pin and nothing else. */
  const openPin = async (home: LiveResourceReader, view: typeof PINNED_VIEW.reference) =>
    read.result.parse(await home.call('resourceViews.open', { projectKey: PROJECT, view }, DESKTOP))

  it('drops what either plugin may not read, and ends with the view', async () => {
    live.installPipelines(
      pipelinesFor(
        Object.fromEntries(
          homeManifest.contributes.liveResourceReads.map(({ type }) => [type, [HISTORY, HOME]])
        )
      )
    )
    const home = live.host.install(homeManifest, [PROJECT])
    const waiting = await propose()
    const reference = { ...PINNED_VIEW.reference, viewId: waiting }
    expect(await openPin(home, reference)).toEqual(PINNED_VIEW.removed)
    await decide(waiting, 'save')

    const granted = await openPin(home, reference)
    expect(granted).toMatchObject({ status: 'open', revision: 1, sources: [{ withheld: [] }] })
    expect(Object.keys(granted).toSorted()).toEqual(Object.keys(PINNED_VIEW.granted).toSorted())
    expect(JSON.stringify(granted)).toContain(COST)

    live.installPipelines(pipelinesFor({ 'run-delivery': [HISTORY] }))
    expect(await openPin(home, reference)).toMatchObject({
      sources: [{ state: 'unavailable', reason: 'not_permitted', records: [] }]
    })
    // As shipped, Pipelines keeps costs from this plugin.
    live.installPipelines(shippedManifest('plugins/pipelines'))
    const revoked = await openPin(home, reference)
    expect(revoked).toMatchObject({
      sources: [{ withheld: PINNED_VIEW.revoked.sources[0]?.withheld }]
    })
    expect(JSON.stringify(revoked)).not.toContain(COST)
    // The owner's own view still has it, and a pin that goes away takes nothing with it.
    expect(shown(await openFor(owner, waiting))).toContain('$1.20')

    await reviews().change(owner, here, { viewId: waiting, revision: 1 })
    expect(await openPin(home, reference)).toEqual(PINNED_VIEW.removed)
  })

  it('names a saved view for Project Resources, and neither a proposal nor a removed one', async () => {
    const home = live.host.install(shippedManifest('plugins/project-resources'), [PROJECT])
    live.host.hooks.provide = (input, invocation) => {
      const caller = pluginCaller.parse(invocation)
      return resolveViewReference(
        {
          invocation: caller,
          requests: {
            verify: async (query) => z.boolean().parse(await history.call('requests.verify', query))
          },
          resourceViews: {
            list: async (params) =>
              listed.result.parse(await history.call(listed.name, params, caller))
          }
        },
        input
      )
    }
    const viewId = await propose()
    const resolve = () =>
      home.call(
        'requests.send',
        {
          pluginKey: HISTORY,
          name: 'captures.resolve',
          version: 1,
          projectKey: PROJECT,
          input: { type: 'view', id: viewId }
        },
        DESKTOP
      )
    expect(await resolve()).toEqual({ available: true, result: { state: 'missing' } })
    await decide(viewId, 'save')
    expect(await resolve()).toEqual({
      available: true,
      result: { state: 'found', title: definition.title, revision: '1' }
    })
    await reviews().change(owner, here, { viewId, revision: 1 })
    expect(await resolve()).toEqual({ available: true, result: { state: 'missing' } })
  })

  it('answers a plugin that the view is not shared with as if there were none', async () => {
    const viewId = await saved()
    const stranger = live.host.install({ ...homeManifest, publisher: 'lab', id: 'stranger' }, [
      PROJECT
    ])
    expect(await openPin(stranger, { ...PINNED_VIEW.reference, viewId })).toEqual(
      PINNED_VIEW.removed
    )
  })
})
