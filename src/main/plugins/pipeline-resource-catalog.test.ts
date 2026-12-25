import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runAgentTool } from '../../../examples/plugins/run-history/src/agent-tools'
import {
  PROJECT,
  RUN,
  STARTED_AT
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import { liveResourceOpenResult } from '../../shared/plugins/live-resources'
import { toolCatalog, toolResult } from '../../shared/plugins/plugin-tools'
import {
  resourceCatalogDescribeResult,
  resourceCatalogListResult,
  resourceCatalogReadResult
} from '../../shared/plugins/resource-catalog'
import {
  DESKTOP,
  followRunResource,
  livePipelineHost,
  pipelinesFor,
  shippedManifest
} from './live-pipeline-host.test-fixture'
import type { LiveResourceReader } from './live-resource-host.test-fixture'

const AGENT = { ...DESKTOP, kind: 'local-cli' as const, subject: 'local' }
let live: ReturnType<typeof livePipelineHost>
let history: LiveResourceReader

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT })
  live = livePipelineHost()
  history = live.host.install(shippedManifest('examples/plugins/run-history'), [PROJECT])
  live.recorded.review('c0ffee12'.repeat(5))
  live.recorded.archive()
  live.recorded.usage('1200000', 1)
})
afterEach(() => {
  live.recorded.store.close()
  vi.useRealTimers()
})

/** The shipped example's tools, with the real host behind the worker's calls. */
const context = {
  liveResources: {
    open: async (input: object) =>
      liveResourceOpenResult.parse(await history.call('liveResources.open', input, AGENT))
  },
  resourceCatalog: {
    list: async (input: object) =>
      resourceCatalogListResult.parse(await history.call('resourceCatalog.list', input, AGENT)),
    describe: async (input: object) =>
      resourceCatalogDescribeResult.parse(
        await history.call('resourceCatalog.describe', input, AGENT)
      ),
    read: async (input: object) =>
      resourceCatalogReadResult.parse(await history.call('resourceCatalog.read', input, AGENT))
  },
  resourceViews: { preview: vi.fn(), list: vi.fn() }
}
const call = async (name: string, input: object = {}) =>
  toolResult.parse(
    await runAgentTool(context, PROJECT, { method: 'call', projectKey: PROJECT, name, input })
  )
async function list(query = '') {
  const result = await call('resources_list', { query })
  const page = resourceCatalogListResult.parse(result.ok ? result.value : null)
  if (page.status !== 'listed') {
    throw new Error(page.reason)
  }
  return new Map(page.entries.map(({ type, handle }) => [type, handle]))
}

it('gives an agent what a panel shows, at the same revision and coverage, and writes nothing', async () => {
  const { host, recorded } = live
  const [changes, run] = [recorded.changes.length, recorded.runs.getRun(PROJECT, RUN)]
  const tools = toolCatalog.parse(
    await runAgentTool(context, PROJECT, { method: 'list', projectKey: PROJECT })
  )
  expect(JSON.stringify(tools)).not.toMatch(/run-status|quirky\.pipelines/)
  const handles = await list()
  expect([...handles.keys()].toSorted()).toEqual([
    'recent-runs',
    'run',
    'run-cost',
    'run-delivery',
    'run-status',
    'run-verification'
  ])

  for (const type of ['run', 'run-status', 'run-cost', 'run-verification']) {
    const panel = await followRunResource(history, type)
    await panel.next()
    const view = panel.view()
    expect(await call('resources_read', { handle: handles.get(type), key: RUN })).toMatchObject({
      ok: true,
      value: {
        revision: view?.cursor,
        coverage: view?.coverage,
        records: [...(view?.records ?? [])].map(([id, value]) => ({ id, value })),
        next: null
      }
    })
  }
  // The host numbers each derived view for itself, so its sources say what it was read from.
  const panel = await followRunResource(history, 'run-delivery')
  const summary = await panel.latest()
  expect(summary).toMatchObject({ delivery: 'verified', sources: [{ state: 'current' }, {}, {}] })
  const delivery = { handle: handles.get('run-delivery'), key: RUN }
  expect(await call('resources_read', delivery)).toMatchObject({
    ok: true,
    value: {
      coverage: panel.view()?.coverage,
      records: expect.arrayContaining([{ id: 'summary', value: summary }])
    }
  })
  expect(
    await call('resources_read', { handle: handles.get('recent-runs'), key: 'recent' })
  ).toMatchObject({ ok: true, value: { records: [{ value: { runId: RUN } }] } })

  expect(recorded.changes).toHaveLength(changes)
  expect(recorded.runs.getRun(PROJECT, RUN)).toEqual(run)
  expect(host.calls.every(({ command }) => command.startsWith('live.'))).toBe(true)
})

it('takes withdrawn costs out of the search, the fields and every answer', async () => {
  expect((await list('cost')).size).toBeGreaterThan(0)
  const before = (await list()).get('run-delivery')
  live.installPipelines(pipelinesFor({ run: ['lab.nobody'], 'run-cost': ['lab.nobody'] }))
  expect(await call('resources_read', { handle: before, key: RUN })).toMatchObject({
    ok: false,
    code: 'stale_handle'
  })
  expect(await list('cost')).toEqual(new Map())
  const handle = (await list('delivered')).get('run-delivery')
  expect(JSON.stringify(await call('resources_describe', { handle }))).not.toContain('cost')
  const answer = await call('resources_read', { handle, key: RUN })
  expect(answer).toMatchObject({
    ok: true,
    value: { coverage: { state: 'partial', missing: ['cost'] } }
  })
  expect(JSON.stringify(answer)).not.toMatch(/1200000|micros/)
})
