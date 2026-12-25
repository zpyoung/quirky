import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  PROJECT,
  RUN,
  STARTED_AT,
  type RecordedRuns
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import {
  followRunResource,
  installRunReader,
  livePipelineHost,
  OTHER_PROJECT as OTHER,
  subscribeToRun
} from './live-pipeline-host.test-fixture'
import type { LiveResourceHost } from './live-resource-host.test-fixture'

let host: LiveResourceHost
let recorded: RecordedRuns

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  ;({ host, recorded } = livePipelineHost())
})
afterEach(() => {
  recorded.store.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('brings cost readers a late correction that status readers get no sign of', async () => {
  const history = await followRunResource(installRunReader(host, 'lab', 'run-history'), 'run')
  const status = await followRunResource(
    installRunReader(host, 'quirky', 'project-resources'),
    'run-status'
  )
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
  const following = followRunResource(installRunReader(host, 'lab', 'run-history'), 'run')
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
  const resources = installRunReader(host, 'quirky', 'project-resources')
  const history = installRunReader(host, 'lab', 'run-history', [PROJECT, OTHER])
  await expect(subscribeToRun(resources, 'run')).rejects.toThrow('scope_denied')
  await expect(subscribeToRun(resources, 'run-stage', { key: `${RUN}.0` })).rejects.toThrow(
    'scope_denied'
  )
  await expect(subscribeToRun(resources, 'run-status', { projectKey: OTHER })).rejects.toThrow(
    'scope_denied'
  )
  expect(host.calls).toHaveLength(0)

  const elsewhere = await subscribeToRun(history, 'run', { projectKey: OTHER })
  const never = await subscribeToRun(history, 'run', { projectKey: OTHER, key: 'run_never' })
  expect(elsewhere).toEqual({ status: 'unavailable', reason: 'missing' })
  expect(never).toEqual(elsewhere)

  const held = await followRunResource(resources, 'run-status')
  expect(await held.next()).toBe('snapshot')
  host.grants['quirky.project-resources'] = []
  host.reconcile()
  recorded.archive()
  expect(await held.next()).toBe('closed:revoked')
})
