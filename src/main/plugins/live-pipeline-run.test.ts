import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  PROJECT,
  recordedRuns,
  RUN,
  STARTED_AT,
  type RecordedRuns
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import { reportRunChanges } from '../../../plugins/pipelines/src/worker-live-runs'
import { applyResourceFrame, type ResourceView } from '../../packages/plugin-sdk/live-resources'
import {
  liveResourceNextResult,
  liveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import {
  IDENTITIES,
  liveResourceHost,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'

const OTHER = 'project:other'
const PIPELINES = 'quirky.pipelines'
const CALLER = { kind: 'desktop' as const, subject: 'owner', projectKeys: [PROJECT, OTHER] }
const invocationSchema = z.object({ kind: z.literal('plugin'), projectKeys: z.tuple([z.string()]) })

let host: LiveResourceHost
let recorded: RecordedRuns

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = liveResourceHost()
  host.identities.current = {
    ...IDENTITIES,
    projects: ['p1', 'other'].map((id) => ({ id, displayName: id, sourceRepoIds: [] }))
  }
  const file = new URL('../../../plugins/pipelines/quirky-plugin.json', import.meta.url)
  const manifest = readFileSync(file, 'utf8').replace('__FIRST_V2_HOST__', '2.0.0')
  const provider = host.install(JSON.parse(manifest), [PROJECT, OTHER])
  recorded = recordedRuns({
    onRunChanges: (changes) =>
      reportRunChanges(
        {
          liveResources: {
            changed: async (signal) => {
              await provider.call('liveResources.changed', signal)
              return null
            }
          }
        },
        changes
      )
  })
  host.hooks.answer = ({ type, key, since }) => {
    const { invocation } = host.calls.at(-1) ?? {}
    const [inProject] = invocationSchema.parse(invocation).projectKeys
    return recorded.read(type, key, since, { inProject })
  }
})
afterEach(() => {
  recorded.store.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function installReader(publisher: string, id: string, projects = [PROJECT]) {
  const manifest = readerManifest(id)
  const liveResourceReads = ['run', 'run-status', 'run-stage'].map((type) => ({
    pluginKey: PIPELINES,
    type,
    schemas: [1]
  }))
  return host.install({ ...manifest, publisher, contributes: { liveResourceReads } }, projects)
}

const subscribe = async (
  reader: LiveResourceReader,
  type: string,
  { projectKey = PROJECT, key = RUN } = {}
) =>
  liveResourceSubscribeResult.parse(
    await reader.call(
      'liveResources.subscribe',
      { projectKey, resource: { provider: PIPELINES, type, key } },
      CALLER
    )
  )

async function follow(reader: LiveResourceReader, type: string) {
  const opened = await subscribe(reader, type)
  if (opened.status !== 'subscribed') {
    throw new Error(opened.reason)
  }
  const resource = { provider: PIPELINES, type, key: RUN, projectKey: PROJECT }
  let view: ResourceView | null = null
  return {
    records: () => view?.records ?? null,
    async next(waitMs = 1_000): Promise<string> {
      const input = { projectKey: PROJECT, subscription: opened.subscription, waitMs }
      const [settled] = await Promise.allSettled([
        reader.call('liveResources.next', input, CALLER),
        vi.advanceTimersByTimeAsync(waitMs)
      ])
      if (settled.status === 'rejected') {
        throw settled.reason
      }
      const answer = liveResourceNextResult.parse(settled.value)
      if (answer.status !== 'frame') {
        return answer.status
      }
      const result = applyResourceFrame(view, answer.frame, { resource, schemas: [1] })
      if (result.status === 'refused') {
        throw new Error(result.reason)
      }
      view = result.status === 'updated' ? result.view : null
      return result.status === 'closed' ? `closed:${result.reason}` : answer.frame.kind
    }
  }
}

it('brings cost readers a late correction that status readers get no sign of', async () => {
  const history = await follow(installReader('lab', 'run-history'), 'run')
  const status = await follow(installReader('quirky', 'project-resources'), 'run-status')
  expect([await history.next(), await status.next()]).toEqual(['snapshot', 'snapshot'])

  recorded.archive()
  expect([await history.next(), await status.next()]).toEqual(['change', 'change'])
  expect(status.records()?.get('run')).toMatchObject({ status: 'completed' })

  recorded.usage('4500', 1)
  expect([await history.next(), await status.next()]).toEqual(['change', 'waiting'])
  expect(history.records()?.get('run')).toMatchObject({
    status: 'completed',
    cost: { micros: '4500' }
  })
  expect(status.records()?.get('run')).not.toHaveProperty('cost')
})

it('delivers a stage update that commits while the first view is being read', async () => {
  const { answer } = host.hooks
  const gate = Promise.withResolvers<void>()
  host.hooks.answer = async (request) => {
    const first = answer(request)
    await gate.promise
    return first
  }
  const following = follow(installReader('lab', 'run-history'), 'run')
  await vi.advanceTimersByTimeAsync(0)
  expect(host.calls).toHaveLength(1)
  recorded.update((run) => {
    run.stages.build!.status = 'waiting-on-you'
  })
  gate.resolve()

  const reader = await following
  expect(await reader.next()).toBe('snapshot')
  expect(reader.records()?.get('stage.0')).toMatchObject({ status: 'open' })
  expect(await reader.next()).toBe('change')
  expect(reader.records()?.get('stage.0')).toMatchObject({ status: 'waiting-on-you' })
})

it('refuses undeclared consumers and ungranted projects alike, and closes a revoked reader', async () => {
  const resources = installReader('quirky', 'project-resources')
  const history = installReader('lab', 'run-history', [PROJECT, OTHER])
  await expect(subscribe(resources, 'run')).rejects.toThrow('scope_denied')
  await expect(subscribe(resources, 'run-stage', { key: `${RUN}.0` })).rejects.toThrow(
    'scope_denied'
  )
  await expect(subscribe(resources, 'run-status', { projectKey: OTHER })).rejects.toThrow(
    'scope_denied'
  )
  expect(host.calls).toHaveLength(0)

  const elsewhere = await subscribe(history, 'run', { projectKey: OTHER })
  const never = await subscribe(history, 'run', { projectKey: OTHER, key: 'run_never' })
  expect(elsewhere).toEqual({ status: 'unavailable', reason: 'missing' })
  expect(never).toEqual(elsewhere)

  const held = await follow(resources, 'run-status')
  expect(await held.next()).toBe('snapshot')
  host.grants['quirky.project-resources'] = []
  host.reconcile()
  recorded.archive()
  expect(await held.next()).toBe('closed:revoked')
})
