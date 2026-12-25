import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BUILD,
  FOLDER,
  liveResourceHost,
  PROJECT,
  readerManifest,
  WORKTREE_WORKSPACE,
  type LiveResourceHost
} from './live-resource-host.test-fixture'
import { PAIRED_STREAM_LEASE_MS, PAIRED_STREAM_LIMITS } from './paired-live-resource-streams'
import {
  BOTH_PAIRED,
  followPaired,
  pairedLink,
  pairedManifest,
  READER,
  V1_PAIRED,
  type PairedLink
} from './paired-resource-link.test-fixture'

const PASSED = { title: 'Nightly', status: 'passed' }
/** Longer than the slowest reconnect. */
const RECONNECT_MS = 30_000

let host: LiveResourceHost
let provider: ReturnType<LiveResourceHost['install']>
let phone: PairedLink

function start(versions = V1_PAIRED) {
  const started = liveResourceHost()
  const builds = started.install(pairedManifest(versions))
  started.install(readerManifest())
  return { started, builds }
}
const allow = (grants: Record<string, string[]>) =>
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify(
      Object.fromEntries(Object.entries(grants).map(([id, keys]) => [id, { [READER]: keys }]))
    )
  )
const settle = (ms = 200) => vi.advanceTimersByTimeAsync(ms)

async function commit(build: { title: string; status: string }, projectKey = PROJECT) {
  host.source.set(BUILD.key, build)
  await provider.call('liveResources.changed', {
    projectKey,
    type: BUILD.type,
    key: BUILD.key
  })
  await settle()
}

/** Holds the provider's answers until the returned function runs. */
function gateAnswers() {
  const gate = Promise.withResolvers<void>()
  host.hooks.answer = async (request) => {
    await gate.promise
    return host.source.answer(request)
  }
  return gate.resolve
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  allow({ phone: [PROJECT, FOLDER], laptop: [PROJECT] })
  ;({ started: host, builds: provider } = start())
  phone = pairedLink(host)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('following over a paired connection', () => {
  it.each([
    ['worktree', WORKTREE_WORKSPACE, PROJECT],
    ['folder', FOLDER, FOLDER]
  ])('follows a %s workspace without sending its path', async (_kind, workspace, projectKey) => {
    const view = followPaired(phone, { workspace })
    await settle()
    expect(view.last()).toMatchObject({ status: 'live' })
    expect(view.build()).toEqual({ title: 'Nightly', status: 'running' })
    expect(view.view()?.address.projectKey).toBe(projectKey)

    await commit(PASSED, projectKey)
    expect(view.build()).toEqual(PASSED)
    expect(phone.frames().map(({ frame }) => frame.kind)).toEqual(['snapshot', 'change'])
    // the frames hold a random base64url grant, which can spell a short word but not a slash or quote
    expect(JSON.stringify(phone.sent)).not.toMatch(/\/srv|checkout|"cost|reviewer/)
  })

  it('ends the view when its workspace moves to another project', async () => {
    const view = followPaired(phone, { workspace: WORKTREE_WORKSPACE })
    await settle()
    const [tree] = host.identities.current.worktrees
    host.identities.current = {
      ...host.identities.current,
      worktrees: [{ ...tree, projectId: 'elsewhere' }]
    }
    await commit(PASSED)
    await settle(PAIRED_STREAM_LEASE_MS)
    expect(view.last()).toEqual({ status: 'closed', reason: 'revoked' })
  })

  it('sends one frame at a time over a slow link and keeps its lease', async () => {
    const view = followPaired(phone)
    await settle()
    phone.isSlow = true
    for (let index = 0; index < 20; index += 1) {
      await commit({ title: `build ${index}`, status: 'running' })
    }
    expect(phone.frames()).toHaveLength(2)
    await settle(PAIRED_STREAM_LEASE_MS * 2)
    phone.isSlow = false
    phone.arrive()
    await settle()
    expect(view.build()).toMatchObject({ title: 'build 19' })
    expect(phone.frames()).toHaveLength(3)
    expect(phone.sent.filter(({ type }) => type === 'ready')).toHaveLength(1)
  })

  it('redacts a path or token that a provider puts into a declared field', async () => {
    host.source.set(BUILD.key, {
      title: 'Built /Users/ada/app/out.log',
      status: `ghp_${'a'.repeat(36)}\nsee file:///Users/ada/app/index.html`
    })
    const view = followPaired(phone)
    await settle()
    expect(view.build()).toEqual({
      title: 'Built [redacted-path]',
      status: '[redacted-secret]\nsee [redacted-path]'
    })
  })

  it.each([
    ['GITHUB_TOKEN=abc123', 'GITHUB_TOKEN=[redacted]'],
    ['deploy --token abc123', 'deploy --token [redacted]'],
    ['Authorization: Basic YTpi', 'Authorization: [redacted]'],
    ['from https://abc123@git.example.com/x', 'from https://git.example.com/x']
  ])('redacts the credential in %j', async (status, shown) => {
    host.source.set(BUILD.key, { title: 'build', status })
    const view = followPaired(phone)
    await settle()
    expect(view.build()).toMatchObject({ status: shown })
  })

  it('refuses a frame that grows past the limit', async () => {
    host.source.set(BUILD.key, { title: '/a/\n'.repeat(60_000), status: 'running' })
    const view = followPaired(phone)
    await settle()
    expect(phone.frames()).toEqual([])
    expect(view.last()).toEqual({ status: 'unavailable', reason: 'too_large' })
  })
})

describe('reconnecting', () => {
  it('continues with only what changed while it was away', async () => {
    const view = followPaired(phone)
    await settle()
    phone.cut()
    expect(view.last()).toMatchObject({ status: 'connecting' })
    expect(view.build()).toMatchObject({ status: 'running' })
    await commit(PASSED)
    expect(phone.frames()).toHaveLength(1)

    phone.isDown = false
    await settle(RECONNECT_MS)
    expect(view.build()).toEqual(PASSED)
    expect(phone.sent.at(-1)).toMatchObject({ frame: { kind: 'change', changed: [{}] } })
    expect(phone.sent.filter(({ type }) => type === 'ready')).toMatchObject([
      { resumed: false },
      { resumed: true }
    ])
  })

  it('reads nothing while out of sight, then asks whether what it holds still counts', async () => {
    const view = followPaired(phone)
    await settle()
    view.pause()
    await settle(0)
    expect(vi.getTimerCount()).toBe(1) // The view's own expiry.
    view.resume()
    await settle()
    expect(phone.sent.findLast(({ type }) => type === 'ready')).toMatchObject({ resumed: true })
    expect(phone.sent.at(-1)).toMatchObject({ frame: { kind: 'change', changed: [] } })

    view.pause()
    const [reads, frames] = [host.calls.length, phone.frames().length]
    await commit(PASSED)
    expect(host.calls).toHaveLength(reads)
    expect(phone.frames()).toHaveLength(frames)
    view.resume()
    await settle()
    expect(view.build()).toEqual(PASSED)
  })

  it('sends a fresh snapshot when the changes it missed are gone', async () => {
    const view = followPaired(phone)
    await settle()
    phone.cut()
    host.source.oldestRevision = host.source.revision + 5
    await commit(PASSED)
    phone.isDown = false
    await settle(RECONNECT_MS)
    expect(phone.sent.at(-1)).toMatchObject({
      frame: { kind: 'snapshot', reset: 'cursor_compacted' }
    })
    expect(view.build()).toEqual(PASSED)
  })

  it('holds one stream and one read through a reconnect storm', async () => {
    const views = [followPaired(phone), followPaired(phone)]
    await settle()
    for (let index = 0; index < 60; index += 1) {
      phone.cut()
      phone.isDown = false
      await settle(500)
    }
    await settle(RECONNECT_MS)
    expect(views.map(({ last }) => last()?.status)).toEqual(['live', 'live'])
    expect(host.calls).toHaveLength(1)
    views.forEach((view) => view.release())
    await settle(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('replaces a stream whose first read never finished', async () => {
    const open = gateAnswers()
    const view = followPaired(phone)
    for (let index = 0; index < PAIRED_STREAM_LIMITS.total * 2; index += 1) {
      await settle(500)
      phone.cut()
      phone.isDown = false
    }
    await settle(RECONNECT_MS)
    open()
    await settle()
    expect(host.calls).toHaveLength(1)
    expect(view.last()).toMatchObject({ status: 'live' })
  })

  it('keeps two hosts with the same project, run and cursor apart', async () => {
    const { started: other } = start()
    other.source.set(BUILD.key, { title: 'Other host', status: 'failed' })
    host.source.revision = other.source.revision
    const otherLink = pairedLink(other)
    const [here, there] = [followPaired(phone), followPaired(otherLink)]
    await settle()
    expect(here.build()).toMatchObject({ title: 'Nightly' })
    expect(there.build()).toMatchObject({ title: 'Other host' })
    expect(here.view()?.address).toEqual(there.view()?.address)
    expect(here.view()?.cursor).toEqual(there.view()?.cursor)

    // The same address now answers with the other host, as after a restored backup.
    phone.cut()
    Object.assign(phone.port, otherLink.port)
    await settle(RECONNECT_MS)
    const [, resumed] = otherLink.sent.filter(({ type }) => type === 'ready')
    expect(resumed).toMatchObject({ resumed: false })
    expect(here.build()).toMatchObject({ title: 'Other host' })
  })
})

describe('rights', () => {
  it('sends nothing private after a device is unpaired during catch-up', async () => {
    const view = followPaired(phone)
    await settle()
    phone.cut()
    const open = gateAnswers()
    await commit({ title: 'Secret plan', status: 'passed' })
    phone.isDown = false
    await settle(RECONNECT_MS)
    const before = phone.sent.length

    phone.isPaired = false
    open()
    await settle(RECONNECT_MS)
    expect(phone.sent.slice(before)).toEqual([{ type: 'end' }])
    expect(JSON.stringify(phone.sent)).not.toContain('Secret plan')
    expect(view.last()).toEqual({ status: 'closed', reason: 'revoked' })
    expect(vi.getTimerCount()).toBe(1) // The device's own next question.
  })

  it('stops reading at once when an unpaired device disconnects', async () => {
    followPaired(phone).release()
    const view = followPaired(phone)
    await settle()
    phone.isPaired = false
    phone.cut()
    view.release()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts over under a changed grant, without what the old one showed', async () => {
    ;({ started: host, builds: provider } = start(BOTH_PAIRED))
    phone = pairedLink(host)
    const view = followPaired(phone)
    await settle()
    expect(view.build()).toHaveProperty('cost')

    phone.cut()
    provider = host.install(pairedManifest(V1_PAIRED))
    await commit(PASSED)
    phone.isDown = false
    const states = view.states.length
    await settle(RECONNECT_MS)
    expect(phone.sent.findLast(({ type }) => type === 'ready')).toMatchObject({
      resumed: false
    })
    expect(phone.sent.at(-1)).toMatchObject({ frame: { kind: 'snapshot' } })
    expect(view.build()).toEqual(PASSED)
    const shown = view.states
      .slice(states)
      .flatMap((state) => ('view' in state ? [...(state.view?.records.values() ?? [])] : []))
    expect(JSON.stringify(shown)).not.toContain('micros')
  })

  it('replaces the view when the provider reloads during the stream', async () => {
    const view = followPaired(phone)
    await settle()
    provider = host.install(pairedManifest())
    await settle()
    const [first, second] = phone.frames()
    expect(second).toMatchObject({ frame: { kind: 'snapshot' } })
    expect(second.grant).not.toBe(first.grant)
    expect(view.last()).toMatchObject({ status: 'live' })
  })

  it('never takes a cursor as access', async () => {
    const view = followPaired(phone)
    await settle()
    phone.cut()
    allow({ laptop: [PROJECT] })
    phone.isDown = false
    const before = phone.sent.length
    await settle(RECONNECT_MS)
    expect(phone.sent.slice(before)).toEqual([])
    expect(view.last()).toEqual({ status: 'closed', reason: 'revoked' })
  })

  it('drops what it held out of sight without access, and starts over once that returns', async () => {
    const view = followPaired(phone)
    await settle()
    view.pause()
    allow({ laptop: [PROJECT] })
    const before = phone.sent.length
    view.resume()
    await settle()
    expect(phone.sent.slice(before)).toEqual([])
    expect(view.last()).toEqual({ status: 'closed', reason: 'revoked' })

    allow({ phone: [PROJECT] })
    await settle(RECONNECT_MS)
    expect(phone.sent.slice(before)).toMatchObject([
      { type: 'ready', resumed: false },
      { frame: { kind: 'snapshot' } }
    ])
    expect(view.last()).toMatchObject({ status: 'live' })
  })

  it('leaves the last view on the device while the host restarts', async () => {
    const view = followPaired(phone)
    await settle()
    phone.isDown = true
    host.workflows.close()
    await settle(RECONNECT_MS)
    expect(view.last()).toMatchObject({ status: 'connecting' })
    expect(view.build()).toEqual({ title: 'Nightly', status: 'running' })
  })

  it('closes an open stream when the reader loses the project', async () => {
    const view = followPaired(phone)
    await settle()
    host.grants[READER] = [FOLDER]
    host.reconcile()
    expect(view.last()).toEqual({ status: 'closed', reason: 'revoked' })
    expect(phone.sent.at(-1)).toEqual({ type: 'end' })
  })

  it('takes acknowledgements only from the device that holds the stream', async () => {
    followPaired(phone)
    await settle()
    const [ready] = phone.sent
    const id = ready.type === 'ready' ? ready.stream : ''
    const { streams } = host.workflows.liveResources
    const laptop = pairedLink(host, 'laptop')
    expect(await streams.acknowledge(laptop.device, id, 1)).toBe(false)
    await expect(streams.acknowledge(phone.device, id, 9)).rejects.toThrow('invalid_sequence')
    expect(await streams.acknowledge(phone.device, id, 1)).toBe(true)
  })
})

describe('limits', () => {
  it('ends a view that was let go without a release, and says so to a device that listens', async () => {
    phone.losesReleases = true
    const view = followPaired(phone)
    await settle()
    view.release()
    await settle(PAIRED_STREAM_LEASE_MS)
    expect(phone.sent.slice(-2)).toMatchObject([
      { frame: { kind: 'closed', reason: 'released' } },
      { type: 'end' }
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses one stream too many, but gives up disconnected ones first', async () => {
    const { perDevice } = PAIRED_STREAM_LIMITS
    const follow = () => Array.from({ length: perDevice }, () => followPaired(phone))
    const before = follow()
    await settle()
    const extra = followPaired(phone)
    await settle()
    expect(extra.last()).toEqual({ status: 'unavailable', reason: 'too_many_subscriptions' })
    const laptop = followPaired(pairedLink(host, 'laptop'))
    await settle()
    expect(laptop.last()).toMatchObject({ status: 'live' })

    // The app restarted, so nothing continues the old views and their releases are lost.
    phone.losesReleases = true
    ;[...before, extra].forEach((view) => view.release())
    phone.cut()
    phone.isDown = false
    const after = follow()
    await settle()
    expect(after.map(({ last }) => last()?.status)).toEqual(Array(perDevice).fill('live'))
  })
})

describe('mixed versions', () => {
  it('asks nothing of a host without the capability and drops what it held', async () => {
    const view = followPaired(phone)
    await settle()
    phone.cut()
    phone.capabilities = []
    phone.isDown = false
    const asked = phone.requests.length
    await settle(RECONNECT_MS)
    expect(view.last()).toEqual({ status: 'unavailable', reason: 'unsupported_host' })
    expect(phone.requests).toHaveLength(asked)
  })

  it('gives an older client the newest version it can show', async () => {
    ;({ started: host, builds: provider } = start(BOTH_PAIRED))
    phone = pairedLink(host)
    const older = followPaired(phone, { schemas: [1] })
    const newer = followPaired(phone)
    const newest = followPaired(phone, { schemas: [3] })
    await settle()
    expect(older.build()).toEqual({ title: 'Nightly', status: 'running' })
    expect(newer.build()).toHaveProperty('cost')
    expect(newest.last()).toEqual({ status: 'unavailable', reason: 'unsupported_version' })

    provider = host.install(pairedManifest(BOTH_PAIRED))
    await commit(PASSED)
    expect(older.build()).toEqual(PASSED)
  })

  it('says why a device gets no view', async () => {
    provider = host.install(pairedManifest([{ ...V1_PAIRED[0], paired: undefined }]))
    const view = followPaired(phone)
    await settle()
    expect(view.last()).toEqual({ status: 'unavailable', reason: 'no_paired_version' })

    const sent: unknown[] = []
    await host.workflows.liveResources.streams.serve(
      phone.device,
      {
        handle: crypto.randomUUID(),
        contracts: [2],
        schemas: [1],
        reader: READER,
        projectKey: PROJECT,
        resource: BUILD
      },
      (message) => sent.push(message),
      new AbortController().signal
    )
    expect(sent).toEqual([{ type: 'unavailable', reason: 'unsupported_client' }, { type: 'end' }])
  })
})
