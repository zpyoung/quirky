import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChatReleaseApi,
  ChatReleaseLoadable,
  ChatReleaseRef,
  ChatReleaseStatus
} from '../../../../shared/chat-plugin/chat-release-status'
import { registerChatSlot } from './chat-mounted-slots'
import type { ChatReleaseLoadResult } from './chat-release-loader'
import type { ChatViewModule } from './chat-view-contract'
import {
  CHAT_RELEASE_CONFIRM_DELAY_MS,
  CHAT_RELEASE_CONFIRM_FALLBACK_MS,
  CHAT_RELEASE_LOAD_TIMEOUT_MS,
  startChatReleaseController
} from './chat-release-controller'

const mocks = vi.hoisted(() => ({
  api: null as unknown,
  settled: true,
  gateListeners: new Set<() => void>(),
  loadChatRelease: vi.fn(),
  applyChatReleaseStyles: vi.fn(),
  abandonChatReleaseLoad: vi.fn(),
  unloadChatReleaseStyles: vi.fn(),
  setActiveChatView: vi.fn(),
  setAvatarChatViewOverride: vi.fn(),
  resolveChatViewLoading: vi.fn(),
  setBundledChatView: vi.fn(),
  noteChatViewRollback: vi.fn(),
  dismissChatViewRollbackNotice: vi.fn()
}))

vi.mock('./chat-activation-gate', () => ({
  chatSlotsSettled: () =>
    mocks.settled ? { settled: true } : { settled: false, waitingOn: ['session-1'] },
  subscribeChatSlotsSettled: (listener: () => void) => {
    mocks.gateListeners.add(listener)
    return () => mocks.gateListeners.delete(listener)
  }
}))

vi.mock('./chat-release-loader', () => ({
  loadChatRelease: mocks.loadChatRelease,
  applyChatReleaseStyles: mocks.applyChatReleaseStyles,
  abandonChatReleaseLoad: mocks.abandonChatReleaseLoad,
  unloadChatReleaseStyles: mocks.unloadChatReleaseStyles
}))

vi.mock('./chat-view-registry', () => ({
  readChatReleaseApi: () => mocks.api,
  setActiveChatView: mocks.setActiveChatView,
  setAvatarChatViewOverride: mocks.setAvatarChatViewOverride,
  setBundledChatView: mocks.setBundledChatView,
  resolveChatViewLoading: mocks.resolveChatViewLoading,
  noteChatViewRollback: mocks.noteChatViewRollback,
  dismissChatViewRollbackNotice: mocks.dismissChatViewRollbackNotice
}))

const V1: ChatReleaseRef = { releaseId: 'rel-1', version: '1.1.0' }
const V2: ChatReleaseRef = { releaseId: 'rel-2', version: '1.2.0' }

function loadable(ref: ChatReleaseRef): ChatReleaseLoadable {
  return {
    ...ref,
    url: `quirky-chat-release://release/${ref.releaseId}/chat.mjs`,
    styles: [],
    requires: {}
  }
}

function viewModule(): ChatViewModule {
  return { contract: 1, ChatView: () => null }
}

function status(overrides: Partial<ChatReleaseStatus> = {}): ChatReleaseStatus {
  return {
    effective: null,
    avatarOverride: null,
    candidate: null,
    trial: null,
    previous: null,
    rollbackTarget: null,
    lastFailure: null,
    updateSource: 'none',
    checking: false,
    updateError: null,
    recoveryMode: false,
    ...overrides
  }
}

type FakeApi = ChatReleaseApi & {
  emit(next: ChatReleaseStatus): void
  getStatus: ReturnType<typeof vi.fn>
  beginTrial: ReturnType<typeof vi.fn>
  confirmTrial: ReturnType<typeof vi.fn>
  reportFailure: ReturnType<typeof vi.fn>
}

function installApi(initial: ChatReleaseStatus): FakeApi {
  const listeners = new Set<(next: ChatReleaseStatus) => void>()
  const api: FakeApi = {
    getStatus: vi.fn(async () => initial),
    checkForUpdate: vi.fn(async () => initial),
    installFromFile: vi.fn(async () => initial),
    beginTrial: vi.fn(async (releaseId: string) =>
      initial.candidate?.releaseId === releaseId
        ? {
            ...initial,
            effective: initial.candidate,
            trial: { releaseId, version: initial.candidate.version }
          }
        : initial
    ),
    confirmTrial: vi.fn(async () => initial),
    reportFailure: vi.fn(async () => status()),
    rollBack: vi.fn(async () => initial),
    recoverWindow: vi.fn(async () => undefined),
    setAvatarOverride: vi.fn(async () => initial),
    onChanged: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (next) => {
      for (const listener of listeners) {
        listener(next)
      }
    }
  }
  mocks.api = api
  return api
}

function loadSucceeds(module: ChatViewModule): void {
  mocks.loadChatRelease.mockResolvedValue({ ok: true, module } satisfies ChatReleaseLoadResult)
}

function settle(): void {
  mocks.settled = true
  for (const listener of mocks.gateListeners) {
    listener()
  }
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

let stop: (() => void) | null = null
const unregisterSlots: (() => void)[] = []

function mountSlot(): void {
  unregisterSlots.push(
    registerChatSlot({
      slotId: `slot-${unregisterSlots.length}`,
      surface: 'tab',
      sessionId: 'session-1',
      target: { kind: 'local' },
      hasFocus: () => false
    })
  )
}

function start(): void {
  stop = startChatReleaseController()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  mocks.settled = true
  mocks.api = null
})

afterEach(() => {
  stop?.()
  stop = null
  for (const unregister of unregisterSlots.splice(0)) {
    unregister()
  }
  mocks.gateListeners.clear()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('without the preload bridge', () => {
  it('does nothing', async () => {
    start()
    await flush()

    expect(mocks.resolveChatViewLoading).not.toHaveBeenCalled()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
  })
})

describe('startup', () => {
  it('resolves to the bundled view when no release is effective', async () => {
    const api = installApi(status())
    start()
    await flush()

    expect(mocks.resolveChatViewLoading).toHaveBeenCalledOnce()
    expect(mocks.loadChatRelease).not.toHaveBeenCalled()
    expect(api.reportFailure).not.toHaveBeenCalled()
  })

  it('loads the effective release and makes it the active view', async () => {
    const module = viewModule()
    loadSucceeds(module)
    installApi(status({ effective: loadable(V1) }))
    start()
    await flush()

    expect(mocks.loadChatRelease).toHaveBeenCalledWith(loadable(V1))
    expect(mocks.setActiveChatView).toHaveBeenCalledWith(module, V1)
  })

  it('reports a release that cannot load, then loads what main makes effective', async () => {
    mocks.loadChatRelease.mockResolvedValueOnce({
      ok: false,
      reason: 'incompatible-host',
      detail: 'missing react#useFoo'
    })
    const api = installApi(status({ effective: loadable(V2) }))
    api.reportFailure.mockResolvedValue(status({ effective: null }))
    start()
    await flush()

    expect(api.reportFailure).toHaveBeenCalledWith(
      'rel-2',
      'incompatible-host',
      'missing react#useFoo'
    )
    expect(mocks.resolveChatViewLoading).toHaveBeenCalledOnce()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
  })

  it('falls back to the previous release when main makes it effective', async () => {
    const previous = viewModule()
    mocks.loadChatRelease
      .mockResolvedValueOnce({ ok: false, reason: 'load-error', detail: 'boom' })
      .mockResolvedValueOnce({ ok: true, module: previous })
    const api = installApi(status({ effective: loadable(V2) }))
    api.reportFailure.mockResolvedValue(status({ effective: loadable(V1) }))
    start()
    await flush()

    expect(mocks.setActiveChatView).toHaveBeenCalledWith(previous, V1)
  })

  it('counts a load that takes longer than 5 seconds as a load error', async () => {
    mocks.loadChatRelease.mockReturnValue(new Promise(() => undefined))
    const api = installApi(status({ effective: loadable(V1) }))
    api.reportFailure.mockResolvedValue(status())
    start()
    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_LOAD_TIMEOUT_MS - 1)
    expect(api.reportFailure).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)

    expect(api.reportFailure).toHaveBeenCalledWith('rel-1', 'load-error', expect.any(String))
    expect(mocks.resolveChatViewLoading).toHaveBeenCalledOnce()
  })

  it('confirms a trial that survived the reload once a slot has shown it for the quiet period', async () => {
    loadSucceeds(viewModule())
    mountSlot()
    const api = installApi(status({ effective: loadable(V1), trial: V1 }))
    start()
    await flush()
    expect(api.confirmTrial).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_DELAY_MS)
    await flush()

    expect(api.confirmTrial).toHaveBeenCalledExactlyOnceWith('rel-1')
    expect(mocks.dismissChatViewRollbackNotice).toHaveBeenCalledOnce()
  })

  it('starts the quiet period when the first slot mounts, not when the view is chosen', async () => {
    loadSucceeds(viewModule())
    const api = installApi(status({ effective: loadable(V1), trial: V1 }))
    start()
    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_DELAY_MS * 2)
    expect(api.confirmTrial).not.toHaveBeenCalled()

    mountSlot()
    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_DELAY_MS - 1)
    expect(api.confirmTrial).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(api.confirmTrial).toHaveBeenCalledExactlyOnceWith('rel-1')
  })

  it('confirms anyway when no slot mounts before main would fail the trial', async () => {
    loadSucceeds(viewModule())
    const api = installApi(status({ effective: loadable(V1), trial: V1 }))
    start()
    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_FALLBACK_MS - 1)
    expect(api.confirmTrial).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)

    expect(api.confirmTrial).toHaveBeenCalledExactlyOnceWith('rel-1')
  })

  it('aborts a load that timed out so its late result is discarded', async () => {
    mocks.loadChatRelease.mockReturnValue(new Promise(() => undefined))
    const api = installApi(status({ effective: loadable(V1) }))
    api.reportFailure.mockResolvedValue(status())
    start()
    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_LOAD_TIMEOUT_MS)

    expect(mocks.abandonChatReleaseLoad).toHaveBeenCalledWith('rel-1')
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledWith('rel-1')
  })
})

describe('candidate', () => {
  async function startWithCandidate(): Promise<{ api: FakeApi; module: ChatViewModule }> {
    const module = viewModule()
    loadSucceeds(module)
    mountSlot()
    const api = installApi(status({ candidate: loadable(V1) }))
    start()
    await flush()
    return { api, module }
  }

  it('waits for the chats to settle, then begins the trial and swaps the view', async () => {
    mocks.settled = false
    const { api, module } = await startWithCandidate()

    expect(mocks.loadChatRelease).toHaveBeenCalledWith(loadable(V1))
    expect(api.beginTrial).not.toHaveBeenCalled()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()

    settle()
    await flush()

    expect(api.beginTrial).toHaveBeenCalledExactlyOnceWith('rel-1')
    expect(mocks.setActiveChatView).toHaveBeenCalledWith(module, V1)
  })

  it('confirms after 10 seconds without a render error and clears the rollback notice', async () => {
    const { api } = await startWithCandidate()
    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_DELAY_MS - 1)
    expect(api.confirmTrial).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await flush()

    expect(api.confirmTrial).toHaveBeenCalledExactlyOnceWith('rel-1')
    expect(mocks.dismissChatViewRollbackNotice).toHaveBeenCalledOnce()
  })

  it('keeps the candidate stylesheets off the document until the swap', async () => {
    mocks.settled = false
    await startWithCandidate()
    expect(mocks.loadChatRelease).toHaveBeenCalledOnce()
    expect(mocks.applyChatReleaseStyles).not.toHaveBeenCalled()

    settle()
    await flush()

    expect(mocks.applyChatReleaseStyles).toHaveBeenCalledExactlyOnceWith('rel-1')
    expect(mocks.applyChatReleaseStyles.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setActiveChatView.mock.invocationCallOrder[0]
    )
  })

  it('drops the preloaded candidate styles when main replaces it before the swap', async () => {
    mocks.settled = false
    const { api } = await startWithCandidate()

    api.emit(status({ candidate: null }))
    settle()
    await flush()

    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledWith('rel-1')
  })

  it('does not begin a trial for a candidate main replaced while waiting', async () => {
    mocks.settled = false
    const { api } = await startWithCandidate()

    api.emit(status({ candidate: null }))
    settle()
    await flush()

    expect(api.beginTrial).not.toHaveBeenCalled()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
  })

  it('reports an incompatible candidate and never trials it', async () => {
    mocks.loadChatRelease.mockResolvedValue({
      ok: false,
      reason: 'incompatible-host',
      detail: 'missing react#useFoo'
    })
    const api = installApi(status({ candidate: loadable(V1) }))
    api.reportFailure.mockResolvedValue(status())
    start()
    await flush()

    expect(api.reportFailure).toHaveBeenCalledWith(
      'rel-1',
      'incompatible-host',
      'missing react#useFoo'
    )
    expect(api.beginTrial).not.toHaveBeenCalled()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
  })

  it('records a failed candidate with one report and no trial', async () => {
    mocks.loadChatRelease.mockResolvedValue({ ok: false, reason: 'load-error', detail: 'boom' })
    const api = installApi(status({ candidate: loadable(V1) }))
    start()
    await flush()

    expect(api.reportFailure).toHaveBeenCalledExactlyOnceWith('rel-1', 'load-error', 'boom')
    expect(api.beginTrial).not.toHaveBeenCalled()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
  })

  it('offers each candidate once per window', async () => {
    const { api } = await startWithCandidate()
    api.emit(status({ candidate: loadable(V1), effective: loadable(V1), trial: V1 }))
    await flush()
    api.emit(status({ effective: loadable(V1), candidate: loadable(V1) }))
    await flush()

    expect(api.beginTrial).toHaveBeenCalledOnce()
  })
})

describe('render failure', () => {
  async function startOnTrial(): Promise<FakeApi> {
    const module = viewModule()
    loadSucceeds(module)
    mountSlot()
    const api = installApi(status({ candidate: loadable(V2) }))
    start()
    await flush()
    expect(mocks.setActiveChatView).toHaveBeenCalledWith(module, V2)
    return api
  }

  it('restores the bundled view, notes the rollback, unloads styles and skips the confirm', async () => {
    const api = await startOnTrial()
    mocks.setActiveChatView.mockClear()

    api.emit(
      status({
        effective: null,
        lastFailure: { release: V2, reason: 'render-error', at: '2026-12-15T00:00:00.000Z' }
      })
    )
    await flush()

    expect(mocks.setBundledChatView).toHaveBeenCalledOnce()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
    expect(mocks.noteChatViewRollback).toHaveBeenCalledExactlyOnceWith(V2, 'bundled')
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledWith('rel-2')

    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_DELAY_MS)
    expect(api.confirmTrial).not.toHaveBeenCalled()
  })

  it('restores an installed fallback release when main names one', async () => {
    const api = await startOnTrial()
    const fallback = viewModule()
    mocks.loadChatRelease.mockResolvedValue({ ok: true, module: fallback })
    mocks.setActiveChatView.mockClear()

    api.emit(
      status({
        effective: loadable(V1),
        lastFailure: { release: V2, reason: 'render-error', at: '2026-12-15T00:00:00.000Z' }
      })
    )
    await flush()

    expect(mocks.setActiveChatView).toHaveBeenCalledExactlyOnceWith(fallback, V1)
    expect(mocks.noteChatViewRollback).toHaveBeenCalledExactlyOnceWith(V2, V1)
  })

  it('restores without waiting for the chats to settle', async () => {
    const api = await startOnTrial()
    mocks.settled = false
    mocks.setActiveChatView.mockClear()

    api.emit(
      status({
        effective: null,
        lastFailure: { release: V2, reason: 'render-error', at: '2026-12-15T00:00:00.000Z' }
      })
    )
    await flush()

    expect(mocks.setBundledChatView).toHaveBeenCalledOnce()
  })
})

describe('rollback', () => {
  async function startOnInstalled(): Promise<FakeApi> {
    loadSucceeds(viewModule())
    mountSlot()
    const api = installApi(status({ effective: loadable(V2), previous: V1 }))
    start()
    await flush()
    mocks.setActiveChatView.mockClear()
    return api
  }

  it('waits for the chats to settle before swapping to the bundled view', async () => {
    const api = await startOnInstalled()
    mocks.settled = false

    api.emit(status({ effective: null, previous: V2 }))
    await flush()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()

    settle()
    await flush()

    expect(mocks.setBundledChatView).toHaveBeenCalledOnce()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()
    expect(api.beginTrial).not.toHaveBeenCalled()
  })

  it('swaps to an installed target through a trial that it confirms', async () => {
    const api = await startOnInstalled()
    const target = viewModule()
    mocks.loadChatRelease.mockResolvedValue({ ok: true, module: target })
    mocks.settled = false

    api.emit(status({ effective: loadable(V1), trial: V1, previous: null }))
    await flush()
    expect(mocks.setActiveChatView).not.toHaveBeenCalled()

    settle()
    await flush()
    expect(mocks.setActiveChatView).toHaveBeenCalledExactlyOnceWith(target, V1)
    expect(api.beginTrial).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(CHAT_RELEASE_CONFIRM_DELAY_MS)
    expect(api.confirmTrial).toHaveBeenCalledExactlyOnceWith('rel-1')
  })
})

describe('stylesheets of the release that stops being shown', () => {
  async function startOnInstalled(): Promise<FakeApi> {
    loadSucceeds(viewModule())
    const api = installApi(status({ effective: loadable(V2), previous: V1 }))
    start()
    await flush()
    mocks.unloadChatReleaseStyles.mockClear()
    return api
  }

  it('unloads them after a rollback to the bundled view', async () => {
    const api = await startOnInstalled()

    api.emit(status({ effective: null, previous: V2 }))
    await flush()

    expect(mocks.setBundledChatView).toHaveBeenCalledOnce()
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledExactlyOnceWith('rel-2')
  })

  it('unloads them after a switch to another installed release', async () => {
    const api = await startOnInstalled()

    api.emit(status({ effective: loadable(V1), trial: V1, previous: null }))
    await flush()

    expect(mocks.applyChatReleaseStyles).toHaveBeenLastCalledWith('rel-1')
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledExactlyOnceWith('rel-2')
  })

  it('keeps them while the Avatar override still uses that release', async () => {
    loadSucceeds(viewModule())
    const api = installApi(status({ effective: loadable(V2), avatarOverride: loadable(V2) }))
    start()
    await flush()
    mocks.unloadChatReleaseStyles.mockClear()

    api.emit(status({ effective: null, avatarOverride: loadable(V2) }))
    await flush()
    expect(mocks.setBundledChatView).toHaveBeenCalledOnce()
    expect(mocks.unloadChatReleaseStyles).not.toHaveBeenCalled()

    api.emit(status({ effective: null, avatarOverride: null }))
    await flush()
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledExactlyOnceWith('rel-2')
  })
})

describe('avatar override', () => {
  it('loads the override into the avatar view and clears it when main drops it', async () => {
    const module = viewModule()
    loadSucceeds(module)
    const api = installApi(status({ avatarOverride: loadable(V1) }))
    start()
    await flush()

    expect(mocks.setAvatarChatViewOverride).toHaveBeenCalledWith({ module, release: V1 })

    api.emit(status({ avatarOverride: null }))
    await flush()

    expect(mocks.setAvatarChatViewOverride).toHaveBeenLastCalledWith(null)
  })

  it('returns Avatar to the shared view and reports an override that cannot load', async () => {
    mocks.loadChatRelease.mockResolvedValue({ ok: false, reason: 'load-error', detail: 'boom' })
    const api = installApi(status({ avatarOverride: loadable(V1) }))
    start()
    await flush()

    expect(mocks.setAvatarChatViewOverride).toHaveBeenLastCalledWith(null)
    expect(mocks.setAvatarChatViewOverride).not.toHaveBeenCalledWith(
      expect.objectContaining({ release: V1 })
    )
    expect(api.reportFailure).toHaveBeenCalledExactlyOnceWith('rel-1', 'load-error', 'boom')
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledWith('rel-1')
  })

  it('replaces a loaded override with the shared view when its successor cannot load', async () => {
    const module = viewModule()
    mocks.loadChatRelease
      .mockResolvedValueOnce({ ok: true, module })
      .mockResolvedValueOnce({ ok: false, reason: 'load-error', detail: 'boom' })
    const api = installApi(status({ avatarOverride: loadable(V1) }))
    start()
    await flush()
    expect(mocks.setAvatarChatViewOverride).toHaveBeenLastCalledWith({ module, release: V1 })

    api.emit(status({ avatarOverride: loadable(V2) }))
    await flush()

    expect(mocks.setAvatarChatViewOverride).toHaveBeenLastCalledWith(null)
    expect(mocks.unloadChatReleaseStyles).toHaveBeenCalledWith('rel-1')
  })
})
