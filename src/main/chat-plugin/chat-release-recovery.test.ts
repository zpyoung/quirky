import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatReleaseIdFor,
  type ChatReleaseManifest
} from '../../shared/chat-plugin/chat-release-manifest'
import { emptyChatReleaseState } from './chat-release-state'
import { installVerifiedRelease } from './chat-release-store'
import {
  createRendererHangWatch,
  createTrialWatchdog,
  installChatReleaseWindowRecovery,
  recoverChatReleaseAtStartup
} from './chat-release-recovery'
import type { VerifiedChatRelease } from './chat-release-verify'

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function verifiedRelease(version: string): VerifiedChatRelease {
  const entry = Buffer.from(`export const v = '${version}'`)
  const manifest: ChatReleaseManifest = {
    schema: 1,
    id: 'quirky.chat',
    version,
    contract: 1,
    entry: 'chat.mjs',
    styles: [],
    files: { 'chat.mjs': { sha256: sha256Hex(entry), bytes: entry.length } },
    requires: {},
    builtAt: '2026-12-15T10:00:00.000Z'
  }
  return {
    manifest,
    releaseId: chatReleaseIdFor(manifest, sha256Hex),
    files: new Map([['chat.mjs', entry]]),
    signature: Buffer.from('signature').toString('base64')
  }
}

describe('recoverChatReleaseAtStartup', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'chat-release-recovery-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('fails an interrupted trial and keeps the stored fallback', async () => {
    const fallback = await installVerifiedRelease(root, verifiedRelease('1.0.0'))
    const trialRef = await installVerifiedRelease(root, verifiedRelease('1.1.0'))
    const { state, events } = await recoverChatReleaseAtStartup(
      {
        ...emptyChatReleaseState(),
        active: fallback,
        trial: { release: trialRef, fallback, startedAt: '2026-12-15T10:00:00.000Z' }
      },
      root
    )
    expect(state.trial).toBeNull()
    expect(state.active).toEqual(fallback)
    expect(state.failed).toEqual([trialRef.releaseId])
    expect(state.lastFailure?.reason).toBe('interrupted')
    expect(events).toEqual([{ kind: 'trial-interrupted', release: trialRef }])
  })

  it('fails an active release that no longer re-hashes and falls back to bundled', async () => {
    const missing = { releaseId: 'c'.repeat(64), version: '1.0.0' }
    const { state, events } = await recoverChatReleaseAtStartup(
      { ...emptyChatReleaseState(), active: missing },
      root
    )
    expect(state.active).toBeNull()
    expect(state.failed).toEqual([missing.releaseId])
    expect(state.lastFailure?.reason).toBe('missing-files')
    expect(events).toEqual([{ kind: 'active-missing-files', release: missing }])
  })

  it('also fails a previous release that is missing instead of activating it', async () => {
    const active = { releaseId: 'c'.repeat(64), version: '1.1.0' }
    const previous = { releaseId: 'd'.repeat(64), version: '1.0.0' }
    const { state } = await recoverChatReleaseAtStartup(
      { ...emptyChatReleaseState(), active, previous },
      root
    )
    expect(state.active).toBeNull()
    expect(state.failed).toEqual([active.releaseId, previous.releaseId])
  })

  it('drops a missing previous release without failing the healthy active one', async () => {
    const active = await installVerifiedRelease(root, verifiedRelease('1.1.0'))
    const previous = { releaseId: 'd'.repeat(64), version: '1.0.0' }
    const { state, events } = await recoverChatReleaseAtStartup(
      { ...emptyChatReleaseState(), active, previous },
      root
    )
    expect(state.active).toEqual(active)
    expect(state.previous).toBeNull()
    expect(state.failed).toEqual([])
    expect(events).toEqual([{ kind: 'previous-dropped', release: previous }])
  })

  it('leaves a healthy state unchanged', async () => {
    const active = await installVerifiedRelease(root, verifiedRelease('1.0.0'))
    const loaded = { ...emptyChatReleaseState(), active }
    const { state, events } = await recoverChatReleaseAtStartup(loaded, root)
    expect(state).toEqual(loaded)
    expect(events).toEqual([])
  })

  it('drops a candidate and an Avatar override whose files are gone', async () => {
    const gone = { releaseId: 'e'.repeat(64), version: '2.0.0' }
    const { state, events } = await recoverChatReleaseAtStartup(
      { ...emptyChatReleaseState(), candidate: gone, avatarOverride: gone },
      root
    )
    expect(state.candidate).toBeNull()
    expect(state.avatarOverride).toBeNull()
    expect(state.failed).toEqual([])
    expect(events.map((event) => event.kind)).toEqual([
      'candidate-dropped',
      'avatar-override-dropped'
    ])
  })
})

describe('createRendererHangWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fires once after the threshold of continuous unresponsiveness', () => {
    const onHung = vi.fn()
    const watch = createRendererHangWatch({ thresholdMs: 10_000, onHung })
    watch.unresponsive()
    watch.unresponsive()
    vi.advanceTimersByTime(9_999)
    expect(onHung).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onHung).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(onHung).toHaveBeenCalledTimes(1)
  })

  it('does not fire when the renderer responds in time', () => {
    const onHung = vi.fn()
    const watch = createRendererHangWatch({ thresholdMs: 10_000, onHung })
    watch.unresponsive()
    vi.advanceTimersByTime(5_000)
    watch.responsive()
    vi.advanceTimersByTime(60_000)
    expect(onHung).not.toHaveBeenCalled()
  })

  it('measures a later hang from its own start', () => {
    const onHung = vi.fn()
    const watch = createRendererHangWatch({ thresholdMs: 10_000, onHung })
    watch.unresponsive()
    vi.advanceTimersByTime(5_000)
    watch.responsive()
    watch.unresponsive()
    vi.advanceTimersByTime(9_999)
    expect(onHung).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onHung).toHaveBeenCalledTimes(1)
  })
})

describe('createTrialWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function watchdog() {
    const onConfirmTimeout = vi.fn()
    const onHung = vi.fn()
    const dog = createTrialWatchdog({
      confirmTimeoutMs: 60_000,
      hangMs: 10_000,
      onConfirmTimeout,
      onHung
    })
    return { dog, onConfirmTimeout, onHung }
  }

  it('reports the armed release when it is not confirmed in time', () => {
    const { dog, onConfirmTimeout } = watchdog()
    dog.arm('release-a')
    vi.advanceTimersByTime(59_999)
    expect(onConfirmTimeout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onConfirmTimeout).toHaveBeenCalledExactlyOnceWith('release-a')
  })

  it('does not time out after disarm or when a newer trial replaces it', () => {
    const { dog, onConfirmTimeout } = watchdog()
    dog.arm('release-a')
    dog.disarm()
    vi.advanceTimersByTime(60_000)
    expect(onConfirmTimeout).not.toHaveBeenCalled()
    dog.arm('release-a')
    vi.advanceTimersByTime(30_000)
    dog.arm('release-b')
    vi.advanceTimersByTime(59_999)
    expect(onConfirmTimeout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onConfirmTimeout).toHaveBeenCalledExactlyOnceWith('release-b')
  })

  it('reports a renderer that stays unresponsive', () => {
    const { dog, onHung } = watchdog()
    dog.unresponsive()
    vi.advanceTimersByTime(10_000)
    expect(onHung).toHaveBeenCalledTimes(1)
  })
})

describe('installChatReleaseWindowRecovery', () => {
  function fakeWindow() {
    const fake = { destroyed: false }
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => fake.destroyed })
    return { window, emitter: window, fake }
  }

  function fakeService() {
    return {
      onRendererUnresponsive: vi.fn(),
      onRendererResponsive: vi.fn(),
      setWindowReloader: vi.fn()
    }
  }

  it('forwards hang signals and hands over a reloader', () => {
    const { window, emitter } = fakeWindow()
    const service = fakeService()
    const reload = vi.fn()
    installChatReleaseWindowRecovery({ service, window, reload })
    emitter.emit('unresponsive')
    emitter.emit('responsive')
    expect(service.onRendererUnresponsive).toHaveBeenCalledTimes(1)
    expect(service.onRendererResponsive).toHaveBeenCalledTimes(1)
    const reloader = service.setWindowReloader.mock.calls[0][0]
    reloader()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload a destroyed window', () => {
    const { window, fake } = fakeWindow()
    const service = fakeService()
    const reload = vi.fn()
    installChatReleaseWindowRecovery({ service, window, reload })
    fake.destroyed = true
    service.setWindowReloader.mock.calls[0][0]()
    expect(reload).not.toHaveBeenCalled()
  })

  it('detaches listeners and clears the reloader on dispose', () => {
    const { window, emitter } = fakeWindow()
    const service = fakeService()
    const dispose = installChatReleaseWindowRecovery({ service, window, reload: vi.fn() })
    dispose()
    emitter.emit('unresponsive')
    expect(service.onRendererUnresponsive).not.toHaveBeenCalled()
    expect(service.setWindowReloader).toHaveBeenLastCalledWith(null)
  })
})
