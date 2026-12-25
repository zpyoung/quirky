import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resourceViewState } from '../../packages/plugin-sdk/live-resources'
import { BUILD_RESOURCE_DECLARATION } from '../../packages/plugin-sdk/live-resources-fixtures'
import { follow, frameReader } from './live-resource-follower.test-fixture'
import {
  BUILD,
  FOLDER,
  liveResourceHost,
  OWNER,
  PROJECT,
  providerManifest,
  readerManifest,
  type LiveResourceHost,
  type LiveResourceReader
} from './live-resource-host.test-fixture'
import { pairedManifest } from './paired-resource-link.test-fixture'
import { LIVE_SUBSCRIPTION_LEASE_MS } from './plugin-live-resource-leases'
import { LIVE_RESOURCE_READ_TTL_MS } from './plugin-live-resources'
import { LIVE_SUBSCRIPTION_LIMITS, PluginLiveSubscriptions } from './plugin-live-subscriptions'

const PROVIDER = 'lab.builds'
const PASSED = { title: 'Nightly', status: 'passed' }
const FAILED = { title: 'Nightly', status: 'failed' }

let host: LiveResourceHost
let provider: LiveResourceReader
let board: LiveResourceReader

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = liveResourceHost()
  provider = host.install(providerManifest())
  board = host.install(readerManifest())
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const signal = (projectKey = PROJECT, from = provider) =>
  from.call('liveResources.changed', { projectKey, type: BUILD.type, key: BUILD.key })

/** Commits a change and tells the host, as a provider does. */
async function commit(build: { title: string; status: string }, projectKey = PROJECT) {
  host.source.set(BUILD.key, build)
  await signal(projectKey)
}

const ask = (subscription: string, waitMs: number, check?: () => void) =>
  board.call('liveResources.next', { projectKey: PROJECT, subscription, waitMs }, OWNER, check)

/** Holds the provider's answers, each fixed when it was asked for, until `open`. */
function gateAnswers() {
  const gate = Promise.withResolvers<void>()
  host.hooks.answer = async (request) => {
    const answer = host.source.answer(request)
    await gate.promise
    return answer
  }
  return gate.resolve
}
const answerAtOnce = () => {
  host.hooks.answer = (request) => host.source.answer(request)
}
const refuseToAnswer = () => {
  host.hooks.answer = () => {
    throw new Error('ENOENT /Users/ada/builds.db')
  }
}

/** Neither the provider nor a timer has anything left to do once every reader is gone. */
async function expectNothingRetained() {
  expect(vi.getTimerCount()).toBe(0)
  const reads = host.calls.length
  await signal()
  await vi.advanceTimersByTimeAsync(LIVE_RESOURCE_READ_TTL_MS * 2)
  expect(host.calls).toHaveLength(reads)
}

describe('one consistent stream', () => {
  it('delivers a write that lands while the first view is being read', async () => {
    const open = gateAnswers()
    const opening = follow(board)
    await vi.advanceTimersByTimeAsync(0)
    expect(host.calls).toHaveLength(1)
    await commit(PASSED)
    open()

    const reader = await opening
    expect(await reader.next()).toBe('snapshot')
    expect(reader.build()).toMatchObject({ status: 'running' })
    expect(await reader.next()).toBe('change')
    expect(reader.build()).toMatchObject(PASSED)
    expect(await reader.next()).toBe('waiting')
  })

  it('wakes a waiting reader as soon as the provider reports a change', async () => {
    const reader = await follow(board)
    await reader.next()
    const waiting = ask(reader.subscription, 20_000)
    await commit(PASSED)
    await vi.advanceTimersByTimeAsync(1)
    expect(await waiting).toMatchObject({
      status: 'frame',
      frame: { kind: 'change', changed: [{ value: PASSED }] }
    })
  })

  it('folds a burst into one read and gives a slow reader only the latest state', async () => {
    const reader = await follow(board)
    await reader.next()
    for (let index = 0; index < 20; index += 1) {
      await commit(index % 2 ? PASSED : FAILED)
    }
    expect(await reader.next()).toBe('change')
    expect(host.calls).toHaveLength(2)
    expect(reader.frames.at(-1)).toMatchObject({ base: 1, cursor: { revision: 21 } })
    expect(reader.build()).toMatchObject(PASSED)
  })

  it('continues a returning reader from its cursor, or replaces its view when it cannot', async () => {
    const [stays, leaves] = [await follow(board), await follow(board)]
    await stays.next()
    await leaves.next()
    await leaves.release()
    await commit(PASSED)
    await stays.next()
    const back = await follow(board, { held: leaves.view() ?? undefined })
    expect(await back.next()).toBe('change')
    expect(back.build()).toEqual(stays.build())

    await back.release()
    await stays.release()
    await commit(FAILED)
    const alone = await follow(board, { held: back.view() ?? undefined })
    expect(await alone.next()).toBe('snapshot')
    expect(alone.frames[0]).toMatchObject({ reset: 'cursor_compacted' })
    expect(alone.build()).toMatchObject(FAILED)
  })

  it('reads again when the provider says its data goes stale, without being told', async () => {
    host.hooks.answer = (request) => ({
      ...host.source.answer(request),
      freshness: { observedAt: Date.now(), staleAt: Date.now() + 10_000 }
    })
    const reader = await follow(board)
    await reader.next()
    host.source.set(BUILD.key, PASSED)
    expect(await reader.next(8_000)).toBe('waiting')
    expect(await reader.next(2_000)).toBe('change')
    expect(reader.build()).toMatchObject(PASSED)
  })

  it('renews its access before the view would expire', async () => {
    const reader = await follow(board)
    await reader.next()
    for (let waited = 0; waited < LIVE_RESOURCE_READ_TTL_MS * 2; waited += 25_000) {
      expect(await reader.next(25_000)).toMatch(/^(?:change|waiting)$/)
      const view = reader.view()
      expect(view && resourceViewState(view, Date.now())).toBe('current')
    }
  })
})

describe('sharing', () => {
  it('shares a read between equal viewers only, and frees everything after the last', async () => {
    host.install(readerManifest('rival', [1]))
    const subscriptions = new PluginLiveSubscriptions(host.ports)
    const connected = new Set(['tab-1', 'tab-2', 'tab-3'])
    const attach = async (tab: string, readerKey: string) => {
      const opened = await subscriptions.subscribe(
        { readerKey, principal: 'owner', audience: 'host', isCurrent: () => connected.has(tab) },
        { projectKey: PROJECT, resource: BUILD },
        () => {}
      )
      if (opened.status !== 'subscribed') {
        throw new Error(opened.reason)
      }
      const { take, release } = opened.subscription
      const received = frameReader()
      return {
        ...received,
        release,
        pull() {
          const frame = take()
          return frame && received.apply(frame)
        }
      }
    }
    const change = async (build: typeof PASSED) => {
      host.source.set(BUILD.key, build)
      subscriptions.signal(host.ports.find(PROVIDER)!, {
        projectKey: PROJECT,
        type: BUILD.type,
        key: BUILD.key
      })
      await vi.advanceTimersByTimeAsync(1_000)
    }

    const first = await attach('tab-1', 'lab.board')
    const second = await attach('tab-2', 'lab.board')
    const narrow = await attach('tab-3', 'lab.rival')
    expect(host.calls.map(({ request, invocation }) => ({ request, invocation }))).toMatchObject([
      { request: { schema: 2 }, invocation: { subject: 'lab.board' } },
      { request: { schema: 1 }, invocation: { subject: 'lab.rival' } }
    ])
    expect([first.pull(), second.pull(), narrow.pull()]).toEqual(Array(3).fill('snapshot'))

    connected.delete('tab-1')
    await change(PASSED)
    expect(first.pull()).toBe('closed:revoked')
    expect(first.pull()).toBeNull()
    expect(second.pull()).toBe('change')

    host.source.oldestRevision = host.source.revision + 2
    await change(FAILED)
    expect(second.pull()).toBe('snapshot')
    expect(second.frames.at(-1)).toMatchObject({ reset: 'cursor_compacted' })
    expect(narrow.pull()).toBe('snapshot')
    expect(second.build()).toHaveProperty('cost')
    expect(narrow.build()).toEqual(FAILED)
    expect(JSON.stringify(narrow.frames)).not.toMatch(/cost|micros|reviewer/)
    await expect(attach('tab-1', 'lab.board')).rejects.toThrow('scope_denied')

    second.release()
    narrow.release()
    await expectNothingRetained()
  })

  it('keeps callers and projects apart, and hides which subscriptions exist', async () => {
    const phone = { ...OWNER, kind: 'paired-device' as const, subject: 'phone' }
    const input = { projectKey: PROJECT, resource: BUILD }
    const keptHere = { status: 'unavailable', reason: 'unsupported_version' }
    expect(await board.call('liveResources.open', input, phone)).toEqual(keptHere)
    expect(await board.call('liveResources.subscribe', input, phone)).toEqual(keptHere)
    provider = host.install(pairedManifest())
    const desktop = await follow(board)
    const device = await follow(board, { caller: phone })
    const folder = await follow(board, { projectKey: FOLDER })
    expect(host.calls).toHaveLength(3)
    for (const reader of [desktop, device, folder]) {
      expect(await reader.next()).toBe('snapshot')
    }
    expect(desktop.build()).toHaveProperty('cost')
    expect(device.build()).not.toHaveProperty('cost')
    await commit(PASSED, FOLDER)
    expect(await desktop.next()).toBe('waiting')
    expect(await folder.next()).toBe('change')
    expect(host.calls).toHaveLength(4)

    const { subscription } = desktop
    const steal = (method: string, projectKey: string, caller: typeof OWNER) =>
      board.call(`liveResources.${method}`, { projectKey, subscription }, caller)
    expect(await steal('next', PROJECT, phone)).toEqual({ status: 'ended' })
    expect(await steal('next', FOLDER, OWNER)).toEqual({ status: 'ended' })
    expect(await steal('release', PROJECT, phone)).toBeNull()
    await commit(PASSED)
    expect(await desktop.next()).toBe('change')
  })

  it('withholds paths and secrets from a paired device, whichever way its plugin reads', async () => {
    const phone = { ...OWNER, kind: 'paired-device' as const, subject: 'phone' }
    provider = host.install(pairedManifest())
    host.source.set(BUILD.key, {
      title: 'See /Users/ada/run.log password=hunter22',
      status: 'failed'
    })
    const read = async (caller: typeof OWNER) => {
      const followed = await follow(board, { caller })
      expect(await followed.next()).toBe('snapshot')
      const input = { projectKey: PROJECT, resource: BUILD }
      return [followed.frames, await board.call('liveResources.open', input, caller)].map((told) =>
        JSON.stringify(told)
      )
    }
    for (const told of await read(phone)) {
      expect(told).toContain('failed')
      expect(told).not.toMatch(/ada|hunter22/)
    }
    for (const told of await read(OWNER)) {
      expect(told).toContain('/Users/ada/run.log password=hunter22')
    }
  })

  it('refuses one subscription too many until another is released', async () => {
    const readers = await Promise.all(
      Array.from({ length: LIVE_SUBSCRIPTION_LIMITS.perReader }, () => follow(board))
    )
    expect(host.calls).toHaveLength(1)
    await expect(follow(board)).rejects.toThrow('too_many_subscriptions')
    await readers[0].release()
    await expect(follow(board)).resolves.toBeDefined()
  })

  it('takes change signals only for what the provider declares and may use', async () => {
    const send = (input: object) =>
      provider.call('liveResources.changed', {
        projectKey: PROJECT,
        type: BUILD.type,
        key: BUILD.key,
        ...input
      })
    await expect(send({ type: 'deploy' })).rejects.toThrow('scope_denied')
    await expect(send({ projectKey: 'project:other' })).rejects.toThrow('scope_denied')
    await expect(signal(PROJECT, board)).rejects.toThrow('scope_denied')
    expect(await send({ key: 'bld_unseen' })).toBeNull()
  })
})

describe('reloads', () => {
  it('continues under a compatible reload and drops answers from before it', async () => {
    const reader = await follow(board)
    await reader.next()
    const open = gateAnswers()
    await commit(FAILED)
    await vi.advanceTimersByTimeAsync(100)
    expect(host.calls).toHaveLength(2)

    answerAtOnce()
    host.source.epoch = 'e2'
    host.source.set(BUILD.key, PASSED)
    host.install(providerManifest())
    expect(await reader.next()).toBe('snapshot')
    expect(reader.frames.at(-1)).toMatchObject({ reset: 'epoch_changed' })
    open()
    expect(await reader.next()).toBe('waiting')
    expect(reader.build()).toMatchObject(PASSED)
  })

  it('sends nothing from before a reload until the new provider has answered', async () => {
    const reader = await follow(board)
    await reader.next()
    await commit(FAILED)
    await vi.advanceTimersByTimeAsync(100)
    host.source.set(BUILD.key, PASSED)
    const open = gateAnswers()
    host.install(providerManifest())
    expect(await reader.next()).toBe('waiting')
    open()
    expect(await reader.next()).toBe('change')
    expect(reader.build()).toMatchObject(PASSED)
  })

  it('replaces the view when only an older version is left, without its private fields', async () => {
    const reader = await follow(board)
    await reader.next()
    expect(reader.build()).toHaveProperty('cost')
    host.install(providerManifest({ versions: [BUILD_RESOURCE_DECLARATION.versions[0]] }))
    expect(await reader.next()).toBe('snapshot')
    expect(reader.frames.at(-1)).toMatchObject({ reset: 'schema_changed' })
    expect(reader.build()).toEqual({ title: 'Nightly', status: 'running' })
  })

  it('withholds a change while approvals are being refreshed, without ending the view', async () => {
    const reader = await follow(board)
    await reader.next()
    await commit(PASSED)
    await vi.advanceTimersByTimeAsync(100)
    host.denied.add(PROVIDER)
    expect(await reader.next()).toBe('waiting')
    host.denied.delete(PROVIDER)
    expect(await reader.next()).toBe('change')
    expect(reader.build()).toMatchObject(PASSED)
  })

  it('ends the subscriptions of a reader that reloaded', async () => {
    const before = await follow(board)
    await before.next()
    const { subscription } = before
    board = host.install(readerManifest())
    await expect(before.next()).rejects.toThrow('stale_generation')
    expect(await ask(subscription, 0)).toEqual({ status: 'ended' })
    await expectNothingRetained()
  })

  it('keeps an authorized view as stale while a reloaded provider fails, and backs off', async () => {
    const reader = await follow(board)
    await reader.next()
    refuseToAnswer()
    host.install(providerManifest())
    expect(await reader.next()).toBe('change')
    const stale = reader.view()
    expect(stale && resourceViewState(stale, Date.now())).toBe('stale')
    expect(reader.build()).toMatchObject({ status: 'running' })
    expect(stale?.health).toEqual({ state: 'unreachable', reason: 'provider_failed' })

    const start = host.calls.length
    provider = host.install(providerManifest())
    const attempts: number[] = []
    for (let second = 0; second < 40; second += 1) {
      await signal()
      expect(await reader.next()).toBe('waiting')
      attempts.push(host.calls.length - start)
    }
    // Asks at once, then after 1, 5 and 30 seconds, however often the provider signals.
    expect([1, 4, 8, 39].map((second) => attempts[second])).toEqual([2, 2, 3, 4])

    answerAtOnce()
    host.source.set(BUILD.key, PASSED)
    expect(await reader.next(25_000)).toBe('waiting')
    expect(await reader.next(2_000)).toBe('change')
    const recovered = reader.view()
    expect(recovered && resourceViewState(recovered, Date.now())).toBe('current')
    expect(reader.build()).toMatchObject(PASSED)
  })
})

type Ending = [reason: string, end: () => unknown]
const ENDINGS: Ending[] = [
  ['replaced', () => host.install(providerManifest({ keyspace: 2 }))],
  [
    'unsupported_version',
    () => host.install(providerManifest({ versions: [{ schema: 3, fields: ['headline'] }] }))
  ],
  ['revoked', () => host.install(providerManifest({ consumers: ['lab.rival'] }))],
  ['revoked', () => host.uninstall(PROVIDER)],
  [
    'revoked',
    () => {
      host.denied.add('lab.builds')
      host.reconcile()
    }
  ],
  ['revoked', () => (host.grants['lab.builds'] = [FOLDER])],
  ['revoked', () => (host.grants['lab.board'] = [FOLDER])],
  [
    'missing',
    async () => {
      host.source.builds.delete(BUILD.key)
      await signal()
    }
  ]
]

describe('endings', () => {
  it.each(ENDINGS)('closes every view as %s and keeps nothing (case %#)', async (reason, end) => {
    const readers = [await follow(board), await follow(board)]
    for (const reader of readers) {
      await reader.next()
    }
    host.source.set(BUILD.key, FAILED)
    await end()
    for (const reader of readers) {
      expect(await reader.next()).toBe(`closed:${reason}`)
      expect(reader.view()).toBeNull()
      expect(await reader.next()).toBe('ended')
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tells a waiting reader about a lost grant without waiting for a change', async () => {
    const reader = await follow(board)
    await reader.next()
    const waiting = ask(reader.subscription, 20_000)
    await vi.advanceTimersByTimeAsync(0)
    host.grants['lab.board'] = [FOLDER]
    host.reconcile()
    expect(await waiting).toMatchObject({ frame: { kind: 'closed', reason: 'revoked' } })
  })

  it('never opens a view that was revoked or refused during its first read', async () => {
    const open = gateAnswers()
    const opening = follow(board)
    await vi.advanceTimersByTimeAsync(0)
    host.grants['lab.board'] = [FOLDER]
    host.reconcile()
    open()
    const reader = await opening
    expect(await reader.next()).toBe('closed:revoked')
    expect(reader.frames).toHaveLength(1)

    host.grants['lab.board'] = [PROJECT, FOLDER]
    refuseToAnswer()
    await expect(follow(board)).rejects.toThrow('provider_failed')
    await expectNothingRetained()
  })

  it('stops showing a view when the provider stays away past its expiry', async () => {
    const reader = await follow(board)
    await reader.next()
    const shownUntil = reader.view()?.expiresAt ?? 0
    refuseToAnswer()
    let outcome = ''
    while (!outcome.startsWith('closed')) {
      expect(Date.now()).toBeLessThan(shownUntil + 25_000)
      outcome = await reader.next(25_000)
    }
    expect(outcome).toBe('closed:expired')
    expect(Date.now()).toBeGreaterThanOrEqual(shownUntil)
    await expectNothingRetained()
  })

  it('releases a subscription that its worker stopped asking about', async () => {
    const reader = await follow(board)
    await reader.next()
    await vi.advanceTimersByTimeAsync(LIVE_SUBSCRIPTION_LEASE_MS)
    expect(await reader.next()).toBe('ended')
    await expectNothingRetained()
  })

  it('never delivers a frame to a command that already ended', async () => {
    const reader = await follow(board)
    await reader.next()
    await commit(PASSED)
    await vi.advanceTimersByTimeAsync(100)
    const ended = () => {
      throw new Error('stale_generation')
    }
    await expect(ask(reader.subscription, 0, ended)).rejects.toThrow('stale_generation')
    expect(await reader.next()).toBe('change')
    expect(reader.build()).toMatchObject(PASSED)
  })

  it('survives repeated attach, release, incompatible upgrade and revoke cycles', async () => {
    const rival = host.install(readerManifest('rival', [1]))
    for (let cycle = 0; cycle < LIVE_SUBSCRIPTION_LIMITS.perReader * 2; cycle += 1) {
      const secret = `cycle-${cycle}`
      host.source.set(BUILD.key, { title: secret, status: 'running' })
      const mine = await follow(board)
      const theirs = await follow(rival, { schemas: [1] })
      expect([await mine.next(), await theirs.next()]).toEqual(['snapshot', 'snapshot'])
      if (cycle % 3 === 0) {
        await mine.release()
        await mine.release()
        await theirs.release()
      } else if (cycle % 3 === 1) {
        host.install(providerManifest({ versions: [{ schema: 3, fields: ['headline'] }] }))
        expect(await mine.next()).toBe('closed:unsupported_version')
        expect(await theirs.next()).toBe('closed:unsupported_version')
        provider = host.install(providerManifest())
      } else {
        host.grants['lab.board'] = [FOLDER]
        host.source.set(BUILD.key, { title: `after-${secret}`, status: 'passed' })
        await signal()
        expect(await mine.next()).toBe('closed:revoked')
        expect(await theirs.next()).toBe('change')
        expect(JSON.stringify(mine.frames)).not.toContain('after-')
        host.grants['lab.board'] = [PROJECT, FOLDER]
        await theirs.release()
      }
      expect(vi.getTimerCount()).toBe(0)
      expect(JSON.stringify(theirs.frames)).not.toContain('cost')
    }
    await expectNothingRetained()
  })
})
