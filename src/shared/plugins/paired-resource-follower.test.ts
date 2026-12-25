import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ResourceFrame } from '../../packages/plugin-sdk/live-resources'
import { SAVED_BUILD_ADDRESS } from '../../packages/plugin-sdk/live-resources-fixtures'
import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../host-runtime-capabilities'
import {
  PairedResourceFollower,
  type PairedResourceHandlers,
  type PairedResourcePort,
  type PairedResourceState
} from './paired-resource-follower'

const { provider, type, key, projectKey } = SAVED_BUILD_ADDRESS
const READY = {
  type: 'ready',
  stream: '7b1a4c1e-7d2f-4d8e-9c55-0f6f4c1f7a10',
  projectKey,
  resumed: false,
  leaseMs: 45_000
}
const HOST_AHEAD_MS = 3_600_000

let subscribed: { params: unknown; handlers: PairedResourceHandlers }[]
let acknowledged: unknown[]
let releases: number
let isHeld: boolean
let isReachable: boolean
let isAnswering: boolean
let states: PairedResourceState[]
let follower: PairedResourceFollower
let onState: (state: PairedResourceState) => void

function frame(sequence: number, revision: number, base?: number, grant = 'g1') {
  const sentAt = Date.now() + HOST_AHEAD_MS
  const records = [{ id: 'summary', value: { title: `r${revision}`, status: 'running' } }]
  const current = {
    contract: 1 as const,
    address: { ...SAVED_BUILD_ADDRESS, version: 1 as const },
    expiresAt: sentAt + 300_000,
    cursor: { schema: 1, epoch: 'e1', revision },
    freshness: { observedAt: 1, staleAt: null },
    coverage: { state: 'complete' as const, missing: [] },
    health: { state: 'healthy' as const, reason: null }
  }
  const body: ResourceFrame =
    base === undefined
      ? { ...current, kind: 'snapshot', reset: null, records }
      : { ...current, kind: 'change', base, changed: records, removed: [] }
  return { type: 'frame', sequence, grant, sentAt, frame: body }
}
const receive = (...messages: object[]) =>
  messages.forEach((message) => subscribed.at(-1)?.handlers.onEvent(message))
const resumeSent = () => subscribed.at(-1)?.params
const live = () => states.filter(({ status }) => status === 'live')
const RESUME_AT_1 = { resume: { cursor: { revision: 1 }, grant: 'g1' } }

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  subscribed = []
  acknowledged = []
  releases = 0
  states = []
  onState = (state) => states.push(state)
  isHeld = true
  isReachable = true
  isAnswering = true
  const port: PairedResourcePort = {
    async capabilities() {
      if (!isReachable) {
        throw new Error('offline')
      }
      return [PLUGIN_LIVE_RESOURCES_CAPABILITY]
    },
    async acknowledge(params) {
      acknowledged.push(params)
      if (!isAnswering) {
        throw new Error('timeout')
      }
      return { held: isHeld }
    },
    async release() {
      releases += 1
      return { released: true }
    },
    async subscribe(params, handlers) {
      subscribed.push({ params, handlers })
      return { unsubscribe: () => {} }
    }
  }
  follower = new PairedResourceFollower(
    port,
    { reader: 'lab.board', resource: { provider, type, key }, schemas: [1], projectKey },
    (state) => onState(state)
  )
  await vi.advanceTimersByTimeAsync(0)
  receive(READY, frame(1, 1))
})
afterEach(() => {
  follower.release()
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

it('acknowledges a repeated frame without showing it again', () => {
  receive(frame(1, 1))
  expect(live()).toHaveLength(1)
  expect(acknowledged).toMatchObject([{ sequence: 1 }, { sequence: 1 }])
  receive(frame(2, 2, 1))
  expect(live().at(-1)).toMatchObject({ view: { cursor: { revision: 2 } } })
})

it('stops calling a view live while the host answers nothing on a connection that looks open', async () => {
  isAnswering = false
  await vi.advanceTimersByTimeAsync(15_000)
  expect(states.at(-1)).toMatchObject({
    status: 'connecting',
    view: { cursor: { revision: 1 } }
  })
  isAnswering = true
  await vi.advanceTimersByTimeAsync(15_000)
  expect(states.at(-1)).toMatchObject({ status: 'live', view: { cursor: { revision: 1 } } })
  expect(subscribed).toHaveLength(1)
})

it('asks for what it missed when a frame arrives ahead of an earlier one', async () => {
  receive(frame(3, 3, 2), frame(2, 2, 1))
  expect(live()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(500)
  expect(subscribed).toHaveLength(2)
  expect(resumeSent()).toMatchObject(RESUME_AT_1)
})

it('starts over when the transport repeats an old subscribe that no longer fits', async () => {
  receive(frame(2, 2, 1), { ...READY, resumed: true }, frame(1, 2, 0))
  await vi.advanceTimersByTimeAsync(500)
  expect(subscribed).toHaveLength(2)
  expect(resumeSent()).not.toHaveProperty('resume')
})

it('drops what it shows before a frame sent under another grant', () => {
  receive(frame(2, 2, 1, 'g2'))
  expect(states.at(-1)).toMatchObject({ status: 'connecting', view: null })
})

it.each([
  ['a reason from a newer host', { reason: 'from_a_newer_host' }, 'unavailable'],
  ['no reason at all', {}, 'connecting']
])('reads an unavailable message with %s', (_case, rest, status) => {
  receive({ type: 'unavailable', ...rest })
  expect(states.at(-1)).toMatchObject({ status })
})

it('subscribes again once the host says that the stream is gone', async () => {
  isHeld = false
  await vi.advanceTimersByTimeAsync(READY.leaseMs / 3 + 500)
  expect(subscribed).toHaveLength(2)
  expect(resumeSent()).toMatchObject(RESUME_AT_1)
})

it('stays released when its listener lets go as the connection drops', async () => {
  onState = () => follower.release()
  subscribed.at(-1)?.handlers.onClose()
  await vi.advanceTimersByTimeAsync(500)
  expect(subscribed).toHaveLength(1)
})

it('leaves a key that now names something else alone', async () => {
  const { frame: body, ...message } = frame(2, 2, 1)
  receive({ ...message, frame: { ...body, address: { ...body.address, keyspace: 99 } } })
  expect(states.at(-1)).toEqual({ status: 'closed', reason: 'replaced' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(subscribed).toHaveLength(1)
})

it('stops showing a view at its expiry while the host is away, whatever its clock says', async () => {
  isReachable = false
  subscribed.at(-1)?.handlers.onClose()
  await vi.advanceTimersByTimeAsync(299_000)
  expect(states.at(-1)).toMatchObject({ status: 'connecting', clockOffset: HOST_AHEAD_MS })
  expect(states.at(-1)).toHaveProperty('view.cursor.revision', 1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(states.at(-1)).toMatchObject({ status: 'connecting', view: null })
})

it('ends the stream while out of sight, then asks to continue from what it holds', async () => {
  follower.pause()
  expect(releases).toBe(1)
  subscribed.at(-1)?.handlers.onClose()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(subscribed).toHaveLength(1)
  expect(acknowledged).toHaveLength(1)

  follower.resume()
  expect(states.at(-1)).toMatchObject({ status: 'connecting', view: { cursor: { revision: 1 } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(resumeSent()).toMatchObject(RESUME_AT_1)
  receive(READY)
  expect(states.at(-1)).toMatchObject({ status: 'connecting', view: null })
})

it('forgets a view that expires out of sight, without a request', async () => {
  follower.pause()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(states.at(-1)).toMatchObject({ status: 'connecting', view: null })
  expect(subscribed).toHaveLength(1)
  follower.resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(resumeSent()).not.toHaveProperty('resume')
})
