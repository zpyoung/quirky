import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  followRun,
  readStages,
  unfollowRun
} from '../../../examples/plugins/run-history/src/run-following'
import {
  ResourceFollower,
  type ResourceState
} from '../../../examples/plugins/run-history/src/ui/resource-follower'
import {
  RunFollower,
  type RunState
} from '../../../examples/plugins/run-history/src/ui/run-follower'
import {
  PROJECT,
  RUN,
  STARTED_AT,
  type RecordedRuns
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import { exportRunDetailV1 } from '../../../plugins/pipelines/src/history/run-history'
import {
  liveResourceNextResult,
  liveResourceSubscribeResult
} from '../../shared/plugins/live-resources'
import { livePipelineHost, OTHER_PROJECT, shippedManifest } from './live-pipeline-host.test-fixture'
import type { LiveResourceHost, LiveResourceReader } from './live-resource-host.test-fixture'
import { LIVE_SUBSCRIPTION_LEASE_MS } from './plugin-live-resource-leases'

const OWNER = { kind: 'desktop' as const, subject: 'owner', projectKeys: [PROJECT, OTHER_PROJECT] }
const HISTORY = 'lab.run-history'
/** Longer than one waiting call. */
const ONE_WAIT_MS = 15_000

let host: LiveResourceHost
let recorded: RecordedRuns
let installPipelines: (manifest: object) => void
let history: LiveResourceReader

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  ;({ host, recorded, installPipelines } = livePipelineHost())
  history = host.install(shippedManifest('examples/plugins/run-history'), [PROJECT, OTHER_PROJECT])
})
afterEach(() => {
  recorded.store.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The plugin's worker, with the real host behind its live reads and the real store behind v1. */
const workerContext = {
  liveResources: {
    subscribe: async (input: object) =>
      liveResourceSubscribeResult.parse(
        await history.call('liveResources.subscribe', input, OWNER)
      ),
    next: async (input: object) =>
      liveResourceNextResult.parse(await history.call('liveResources.next', input, OWNER)),
    release: async (input: object) => {
      await history.call('liveResources.release', input, OWNER)
      return null
    }
  },
  requests: {
    async send({ projectKey, input }: { projectKey: string; input: Record<string, unknown> }) {
      const detail = recorded.history.getRunDetail(projectKey, String(input.runId))
      if (!detail) {
        throw new Error('not_found')
      }
      return { available: true as const, result: exportRunDetailV1(detail) }
    }
  }
}
const commands: Record<string, (projectKey: string, input: object) => Promise<unknown>> = {
  'panel.follow': (projectKey, input) => followRun(workerContext, projectKey, input),
  'panel.stages': (projectKey, input) => readStages(workerContext, projectKey, input),
  'panel.unfollow': (projectKey, input) => unfollowRun(workerContext, projectKey, input)
}
const frameAnswer = z.object({ frame: z.object({ kind: z.string() }) })

/** One open panel, over a connection that can drop. */
function openPanel(projectKey = PROJECT) {
  const states: RunState[] = []
  const frames: string[] = []
  const commandsSent: string[] = []
  let connection = Promise.withResolvers<never>()
  let isConnected = true
  connection.promise.catch(() => {})
  const follower = new RunFollower(
    { projectKey, runId: RUN },
    async (command, input) => {
      commandsSent.push(command)
      if (!isConnected) {
        throw new Error('unavailable')
      }
      const answer = await Promise.race([
        commands[command](projectKey, structuredClone(input)),
        connection.promise
      ])
      const { data } = frameAnswer.safeParse(answer)
      if (data) {
        frames.push(data.frame.kind)
      }
      return answer
    },
    (state) => states.push(state)
  )
  follower.start()
  return {
    follower,
    states,
    frames,
    commandsSent,
    shown: () => states.at(-1),
    disconnect() {
      isConnected = false
      connection.reject(new Error('unavailable'))
    },
    reconnect() {
      isConnected = true
      connection = Promise.withResolvers<never>()
      connection.promise.catch(() => {})
    }
  }
}

it('shows a late cost in two open panels from one read each time the run changes', async () => {
  const panels = [openPanel(), openPanel()]
  await vi.advanceTimersByTimeAsync(1_000)
  expect(host.calls).toHaveLength(1)
  for (const { shown } of panels) {
    expect(shown()).toMatchObject({ phase: 'live', run: { status: 'running' } })
  }

  recorded.archive()
  await vi.advanceTimersByTimeAsync(60_000)
  const readsBefore = host.calls.length
  recorded.usage('4500', 1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(host.calls).toHaveLength(readsBefore + 1)
  for (const { shown } of panels) {
    expect(shown()).toMatchObject({
      phase: 'live',
      run: { status: 'completed', archivedAt: expect.any(String), cost: { micros: '4500' } },
      stages: [
        {
          summary: { stageId: 'build', cost: { micros: '4500' } },
          detail: { sessions: [{ cost: { micros: '4500' } }] }
        },
        { summary: { stageId: 'review' } }
      ]
    })
  }
})

it('keeps the last revision through a dropped connection and then reads only what changed', async () => {
  const panel = openPanel()
  await vi.advanceTimersByTimeAsync(1_000)
  panel.disconnect()
  recorded.archive()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(panel.shown()).toMatchObject({ phase: 'reconnecting', run: { status: 'running' } })

  panel.reconnect()
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(panel.shown()).toMatchObject({ phase: 'live', run: { status: 'completed' } })
  expect(panel.frames).toEqual(['snapshot', 'change'])
})

it('drops a run that it can no longer confirm once its grant expires', async () => {
  const panel = openPanel()
  await vi.advanceTimersByTimeAsync(1_000)
  panel.disconnect()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(panel.shown()).toMatchObject({ phase: 'reconnecting', run: null, stages: [] })
})

it('asks for the older read when the provider has no live runs', async () => {
  const { requires, capabilities, contributes, ...rest } = shippedManifest('plugins/pipelines')
  const { liveResources: _contract, ...otherContracts } = z
    .record(z.string(), z.number())
    .parse(requires)
  const { liveResources: _runs, ...otherContributions } = z
    .record(z.string(), z.unknown())
    .parse(contributes)
  host.install(
    {
      ...rest,
      requires: otherContracts,
      capabilities: z
        .array(z.looseObject({ kind: z.string() }))
        .parse(capabilities)
        .filter(({ kind }) => kind !== 'liveResources:provide'),
      contributes: otherContributions
    },
    [PROJECT]
  )
  const panel = openPanel()
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(panel.shown()).toMatchObject({ phase: 'fallback', reason: 'not_provided', run: null })
  expect(panel.commandsSent).toEqual(['panel.follow'])
  expect(host.calls).toHaveLength(0)

  host.install(shippedManifest('plugins/pipelines'), [PROJECT])
  panel.follower.start()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(panel.shown()).toMatchObject({ phase: 'live', run: { status: 'running' } })
})

it('drops the run when the grant goes, and shows nothing of it in another project', async () => {
  const panel = openPanel()
  await vi.advanceTimersByTimeAsync(1_000)
  const other = openPanel(OTHER_PROJECT)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(other.shown()).toMatchObject({ phase: 'unavailable', reason: 'missing', run: null })
  expect(other.states.every(({ run }) => run === null)).toBe(true)

  host.grants[HISTORY] = [OTHER_PROJECT]
  host.reconcile()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(panel.shown()).toMatchObject({
    phase: 'unavailable',
    reason: 'revoked',
    run: null,
    stages: []
  })
})

it('shows the delivery without its costs from the moment they are no longer shared', async () => {
  const cost = '120034560078'
  recorded.usage(cost, 1)
  const states: ResourceState[] = []
  const follower = new ResourceFollower(
    { projectKey: PROJECT, type: 'run-delivery', key: RUN },
    (command, input) => commands[command](PROJECT, structuredClone(input)),
    (state) => states.push(state)
  )
  const shown = () => JSON.stringify([...(states.at(-1)?.view?.records ?? [])])
  follower.start()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(shown()).toContain(cost)

  const manifest = shippedManifest('plugins/pipelines')
  const { liveResources, ...contributes } = z
    .looseObject({ liveResources: z.array(z.looseObject({ type: z.string() })) })
    .parse(manifest.contributes)
  const consumers = ['lab.nobody']
  installPipelines({
    ...manifest,
    contributes: {
      ...contributes,
      liveResources: liveResources.map((resource) =>
        resource.type === 'run-cost' ? { ...resource, consumers } : resource
      )
    }
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(states.at(-1)).toMatchObject({ phase: 'live', view: { coverage: { missing: ['cost'] } } })
  expect(shown()).toContain('withheld')
  expect(shown()).not.toContain(cost)
  follower.close()
})

it('stops reading while hidden and leaves nothing behind once both panels are closed', async () => {
  const idleTimers = vi.getTimerCount()
  const [first, second] = [openPanel(), openPanel()]
  await vi.advanceTimersByTimeAsync(1_000)
  for (const { follower } of [first, second]) {
    follower.pause()
  }
  await vi.advanceTimersByTimeAsync(1_000)
  recorded.usage('1200', 1)
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(host.calls).toHaveLength(1)
  expect(first.shown()).toMatchObject({ run: { cost: { micros: null } } })

  for (const { follower } of [first, second]) {
    follower.start()
  }
  await vi.advanceTimersByTimeAsync(1_000)
  expect(first.shown()).toMatchObject({ phase: 'live', run: { cost: { micros: '1200' } } })

  // A closed tab can't tell the host, so only the lease ends the second subscription.
  first.follower.close()
  second.disconnect()
  second.follower.close()
  const stateCounts = [first, second].map(({ states }) => states.length)
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS + LIVE_SUBSCRIPTION_LEASE_MS)
  const readsBefore = host.calls.length
  recorded.archive()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(host.calls).toHaveLength(readsBefore)
  expect([first, second].map(({ states }) => states.length)).toEqual(stateCounts)
  expect(vi.getTimerCount()).toBe(idleTimers)
})

it('says that a provider stopped answering and recovers without a new view', async () => {
  const panel = openPanel()
  await vi.advanceTimersByTimeAsync(1_000)
  const { answer } = host.hooks
  host.hooks.answer = () => {
    throw new Error('crashed')
  }
  recorded.archive()
  await vi.advanceTimersByTimeAsync(ONE_WAIT_MS)
  expect(panel.shown()).toMatchObject({ phase: 'stale', run: { status: 'running' } })

  host.hooks.answer = answer
  recorded.usage('900', 1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(panel.shown()).toMatchObject({
    phase: 'live',
    run: { status: 'completed', cost: { micros: '900' } }
  })
})
