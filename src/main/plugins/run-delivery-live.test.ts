import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runDeliveryTool } from '../../../examples/plugins/run-history/src/run-delivery-tool'
import {
  PROJECT,
  RUN,
  STARTED_AT
} from '../../../plugins/pipelines/src/history/recorded-run-fixture'
import { liveResourceOpenResult } from '../../shared/plugins/live-resources'
import {
  DESKTOP,
  followRunResource,
  installRunReader,
  livePipelineHost,
  pipelinesFor
} from './live-pipeline-host.test-fixture'

const HISTORY = 'lab.run-history'
const REVIEWER = 'lab.reviewer'
// Long, so that no random epoch or time can contain them.
const DIGEST = 'c0ffee12'.repeat(5)
const NEWER_DIGEST = 'beef0001'.repeat(5)
const COST = '120034560078'
const NEWER_COST = '450034560078'
const NEWEST_COST = '990034560078'
const ANY_COST = new RegExp(`${COST}|${NEWER_COST}|${NEWEST_COST}|micros`)
const ANY_EVIDENCE = new RegExp(`${DIGEST}|${NEWER_DIGEST}|reviewer|required`)

let live: ReturnType<typeof livePipelineHost>

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  live = livePipelineHost()
})
afterEach(() => {
  live.recorded.store.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A completed run whose required check passed on its last commit. */
function deliver() {
  live.recorded.review(DIGEST)
  live.recorded.archive()
  live.recorded.usage(COST, 1)
}
const readsOf = (type: string) =>
  live.host.calls.filter(({ request }) => request.type === type).length

/** Pipelines can't answer for this type until the returned function runs. */
function breakReads(type: string) {
  const { answer } = live.host.hooks
  live.host.hooks.answer = (request) => {
    if (request.type === type) {
      throw new Error(`EACCES /Users/ada/${DIGEST}`)
    }
    return answer(request)
  }
  return () => {
    live.host.hooks.answer = answer
  }
}

describe('one run for readers with different rights', () => {
  it('gives an owner, a viewer, a reviewer and an agent the same facts, less what each may not read', async () => {
    const { host, installPipelines } = live
    deliver()
    const shared = ['run-status', 'run-verification', 'run-delivery']
    installPipelines(
      pipelinesFor({
        ...Object.fromEntries(shared.map((type) => [type, [HISTORY, REVIEWER]])),
        'run-status': [HISTORY, REVIEWER, 'quirky.project-resources'],
        'run-delivery': [HISTORY, REVIEWER, 'quirky.project-resources']
      })
    )
    const history = installRunReader(host, 'lab', 'run-history')
    const owner = await followRunResource(history, 'run-delivery')
    const viewer = await followRunResource(
      installRunReader(host, 'quirky', 'project-resources'),
      'run-delivery'
    )
    const reviewer = await followRunResource(
      installRunReader(host, 'lab', 'reviewer'),
      'run-delivery'
    )

    const whole = await owner.latest()
    expect(whole).toMatchObject({
      delivery: 'verified',
      progress: { done: 2, total: 2 },
      verification: { state: 'verified', verified: 1, required: 1 },
      cost: { currency: 'USD', micros: COST },
      sources: [
        { id: 'run', state: 'current' },
        { id: 'cost', state: 'current' },
        { id: 'verification', state: 'current' }
      ]
    })
    expect(owner.view()?.coverage).toEqual({ state: 'complete', missing: [] })

    expect(await viewer.latest()).toMatchObject({
      delivery: 'unknown',
      status: 'completed',
      progress: { done: 2, total: 2 },
      sources: [
        { id: 'run', state: 'current' },
        { id: 'cost', state: 'withheld', revision: null },
        { id: 'verification', state: 'withheld', revision: null }
      ]
    })
    expect(viewer.view()?.coverage).toEqual({
      state: 'partial',
      missing: ['cost', 'verification']
    })
    expect(JSON.stringify(viewer.frames)).not.toMatch(ANY_COST)
    expect(JSON.stringify(viewer.frames)).not.toMatch(ANY_EVIDENCE)

    expect(await reviewer.latest()).toMatchObject({
      delivery: 'verified',
      verification: { verified: 1, required: 1 }
    })
    expect(reviewer.view()?.coverage).toEqual({ state: 'partial', missing: ['cost'] })
    expect(JSON.stringify(reviewer.frames)).not.toMatch(ANY_COST)

    const agent = { ...DESKTOP, kind: 'local-cli' as const, subject: 'session_1' }
    const answer = await runDeliveryTool(
      {
        liveResources: {
          open: async (input) =>
            liveResourceOpenResult.parse(await history.call('liveResources.open', input, agent))
        }
      },
      PROJECT,
      { method: 'call', projectKey: PROJECT, name: 'run_delivery', input: { runId: RUN } }
    )
    expect(answer).toMatchObject({
      ok: true,
      value: { summary: whole, coverage: { state: 'complete' } }
    })
  })

  it.each([
    ['run-cost', 'cost', ANY_COST, 'verified'],
    ['run-verification', 'verification', ANY_EVIDENCE, 'unknown']
  ])('keeps nothing of %s in an open view that loses it', async (type, field, hidden, delivery) => {
    const { host, recorded, installPipelines } = live
    deliver()
    const history = installRunReader(host, 'lab', 'run-history')
    const view = await followRunResource(history, 'run-delivery')
    expect(await view.latest()).toHaveProperty(field)
    // The host has read these, but the reader hasn't taken them yet.
    recorded.usage(NEWER_COST, 2)
    await vi.advanceTimersByTimeAsync(1_000)
    const [framesBefore, readsBefore] = [view.frames.length, readsOf(type)]

    installPipelines(pipelinesFor({ [type]: ['lab.nobody'] }))
    recorded.usage(NEWEST_COST, 3)
    recorded.review(NEWER_DIGEST)
    const summary = await view.latest()

    expect(view.frames[framesBefore]).toMatchObject({ kind: 'snapshot' })
    expect(summary).toMatchObject({ delivery })
    expect(summary).not.toHaveProperty(field)
    expect(view.view()?.coverage).toEqual({ state: 'partial', missing: [field] })
    expect(JSON.stringify(view.frames.slice(framesBefore))).not.toMatch(hidden)
    expect(readsOf(type)).toBe(readsBefore)
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(hidden)
    const reread = await history.call(
      'liveResources.open',
      {
        projectKey: PROJECT,
        resource: { provider: 'quirky.pipelines', type: 'run-delivery', key: RUN }
      },
      DESKTOP
    )
    expect(JSON.stringify(reread)).not.toMatch(hidden)
  })
})

describe('sources that move apart', () => {
  it('goes on without a source that is taken away during the join while another advances', async () => {
    const { host, recorded, installPipelines } = live
    recorded.review(DIGEST)
    recorded.usage(COST, 1)
    const history = installRunReader(host, 'lab', 'run-history')
    const { answer } = host.hooks
    const gate = Promise.withResolvers<void>()
    host.hooks.answer = async (request) => {
      const held = answer(request)
      if (request.type === 'run-cost') {
        await gate.promise
      }
      return held
    }
    const following = followRunResource(history, 'run-delivery')
    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf('run-cost')).toBe(1)

    installPipelines(pipelinesFor({ 'run-cost': ['lab.nobody'] }))
    recorded.archive()
    gate.resolve()
    const view = await following
    expect(await view.latest()).toMatchObject({
      status: 'completed',
      delivery: 'verified',
      sources: [
        { id: 'run', state: 'current' },
        { id: 'cost', state: 'withheld' },
        { id: 'verification', state: 'current' }
      ]
    })
    expect(view.view()?.coverage).toEqual({ state: 'partial', missing: ['cost'] })
    expect(JSON.stringify(view.frames)).not.toMatch(ANY_COST)
  })

  it('counts a late cost correction once, however often it is reported', async () => {
    const { host, recorded } = live
    deliver()
    const view = await followRunResource(
      installRunReader(host, 'lab', 'run-history'),
      'run-delivery'
    )
    await view.latest()
    recorded.usage(NEWER_COST, 2)
    expect(await view.latest()).toMatchObject({
      delivery: 'verified',
      cost: { micros: NEWER_COST }
    })
    expect(view.records()?.get('stage.0')).toMatchObject({ cost: { micros: NEWER_COST } })

    const before = host.derivations.length
    recorded.usage(NEWER_COST, 2)
    recorded.usage(COST, 1)
    expect(await view.latest()).toMatchObject({ cost: { micros: NEWER_COST } })
    expect(host.derivations).toHaveLength(before)
  })

  it('never turns an old pass green while the newer check is still on its way', async () => {
    const { host, recorded } = live
    recorded.review(DIGEST)
    const view = await followRunResource(
      installRunReader(host, 'lab', 'run-history'),
      'run-delivery'
    )
    await view.latest()

    const { answer } = host.hooks
    const gate = Promise.withResolvers<void>()
    host.hooks.answer = async (request) => {
      const held = answer(request)
      if (request.type === 'run-verification') {
        await gate.promise
      }
      return held
    }
    recorded.review(NEWER_DIGEST, 'failed')
    recorded.archive()
    expect(await view.latest()).toMatchObject({
      status: 'completed',
      delivery: 'unknown',
      verification: { state: 'stale', verified: 0 }
    })
    gate.resolve()
    expect(await view.latest()).toMatchObject({
      status: 'completed',
      delivery: 'unverified',
      verification: { state: 'failed', verified: 0 }
    })
    expect(JSON.stringify(view.frames)).not.toContain('"delivery":"verified"')
  })

  it.each([
    ['stale', { applicability: 'stale', reasons: ['input_changed'] }],
    ['unverified', { applicability: 'unavailable', reasons: ['input_unavailable'] }],
    ['unverified', undefined]
  ] as const)(
    'calls a pass %s once Pipelines itself no longer stands by it: %j',
    async (state, said) => {
      const { host, recorded } = live
      deliver()
      const view = await followRunResource(
        installRunReader(host, 'lab', 'run-history'),
        'run-delivery'
      )
      expect(await view.latest()).toMatchObject({ delivery: 'verified' })
      recorded.update((run, at) => {
        run.stages.review!.applicability = said && {
          service: { applicability: said.applicability, reasons: [...said.reasons], at }
        }
      })
      expect(await view.latest()).toMatchObject({
        delivery: 'unverified',
        verification: { state, verified: 0, required: 1 }
      })
    }
  )

  it('says that evidence is stale or unavailable, and recovers with the provider', async () => {
    const { host, recorded } = live
    deliver()
    const history = installRunReader(host, 'lab', 'run-history')
    const repair = breakReads('run-verification')
    const late = await followRunResource(history, 'run-delivery')
    expect(await late.latest()).toMatchObject({
      delivery: 'unknown',
      sources: [{ state: 'current' }, { state: 'current' }, { state: 'unavailable' }]
    })
    expect(late.view()).toMatchObject({
      coverage: { state: 'partial', missing: ['verification'] },
      health: { state: 'degraded', reason: 'source_not_current' }
    })
    repair()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await late.latest()).toMatchObject({ delivery: 'verified' })
    expect(late.view()?.health.state).toBe('healthy')

    breakReads('run-verification')
    recorded.update(() => {})
    expect(await late.latest()).toMatchObject({
      delivery: 'unknown',
      verification: { state: 'stale', verified: 0, required: 1 },
      sources: [{ state: 'current' }, { state: 'current' }, { state: 'stale' }]
    })
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/ada|c0ffee/)
  })
})

it('stops every read behind the summary with its last reader', async () => {
  const { host, recorded } = live
  const idleTimers = vi.getTimerCount()
  const history = installRunReader(host, 'lab', 'run-history')
  const [first, second] = [
    await followRunResource(history, 'run-delivery'),
    await followRunResource(history, 'run-delivery')
  ]
  expect(host.calls).toHaveLength(3)
  expect(host.derivations).toHaveLength(1)
  await first.latest()
  await first.release()
  recorded.usage(COST, 1)
  expect(await second.latest()).toMatchObject({ cost: { micros: COST } })

  await second.release()
  const [calls, derivations] = [host.calls.length, host.derivations.length]
  recorded.archive()
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(host.calls).toHaveLength(calls)
  expect(host.derivations).toHaveLength(derivations)
  expect(vi.getTimerCount()).toBe(idleTimers)
})
