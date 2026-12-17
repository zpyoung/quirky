// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChatReleaseApi,
  ChatReleaseLoadable,
  ChatReleaseStatus
} from '../../../../shared/chat-plugin/chat-release-status'
import type { ChatViewModule, ChatViewProps, ChatViewSurface } from './chat-view-contract'
import type * as ChatReleaseLoader from './chat-release-loader'

vi.mock('./chat-activation-gate', () => ({
  chatSlotsSettled: () => ({ settled: true }),
  subscribeChatSlotsSettled: () => () => {}
}))

vi.mock('./chat-release-loader', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatReleaseLoader>()
  return {
    ...actual,
    loadChatRelease: async (
      entry: ChatReleaseLoadable
    ): Promise<ChatReleaseLoader.ChatReleaseLoadResult> => ({
      ok: true,
      module: view(entry.releaseId)
    })
  }
})

vi.mock('../chat/chat-view-entry', () => ({ chatViewModule: view('bundled') }))

function view(name: string): ChatViewModule {
  return { contract: 1, ChatView: () => <span>{name}</span> }
}

function release(releaseId: string): ChatReleaseLoadable {
  return {
    releaseId,
    version: '1.1.0',
    url: `quirky-chat-release://release/${releaseId}/chat.mjs`,
    styles: [],
    requires: {}
  }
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

function signedApi(initial: ChatReleaseStatus) {
  let current = initial
  const listeners = new Set<(next: ChatReleaseStatus) => void>()
  function publish(next: ChatReleaseStatus): ChatReleaseStatus {
    current = next
    for (const listener of listeners) {
      listener(current)
    }
    return current
  }
  const api = {
    getStatus: vi.fn(async () => current),
    checkForUpdate: async () => current,
    installFromFile: async () => current,
    beginTrial: vi.fn(async (id: string) => {
      const candidate = current.candidate
      if (!candidate || candidate.releaseId !== id) {
        throw new Error(`No candidate ${id}`)
      }
      return publish({ ...current, candidate: null, effective: candidate, trial: candidate })
    }),
    confirmTrial: vi.fn(async (id: string) => {
      if (current.trial?.releaseId !== id) {
        throw new Error(`No trial ${id}`)
      }
      return publish({ ...current, trial: null })
    }),
    reportFailure: vi.fn(async () => current),
    rollBack: async () => current,
    recoverWindow: async () => {},
    setAvatarOverride: async () => current,
    onChanged(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  } satisfies ChatReleaseApi
  Reflect.set(window, 'api', { chatRelease: api })
  return { api, publish }
}

const props: ChatViewProps = {
  tabId: 'chat',
  sessionId: 'session',
  target: { kind: 'local' },
  agent: 'claude',
  isVisible: true,
  isFocusedGroup: true
}

let disposeGate: (() => void) | undefined

async function mount({ local = false, companion = true } = {}) {
  const runtime = { chatOverride: local }
  vi.stubGlobal('__quirkyLocalModules', runtime)
  // The registry initializes at import time from this window's preload; reset that boundary per test.
  const { ChatReleaseControllerBridge, installLocalChatGate } =
    await import('./ChatReleaseControllerBridge')
  const { useChatViewSelection } = await import('./chat-view-registry')
  const { CHAT_RELEASE_CONFIRM_FALLBACK_MS } = await import('./chat-release-controller')
  const recheck = vi.fn()
  const gate = companion ? installLocalChatGate(recheck) : null
  disposeGate = gate?.dispose

  function Chat({ surface }: { surface: ChatViewSurface }): React.JSX.Element {
    const selected = useChatViewSelection(surface)
    if (selected.kind === 'loading') {
      return <div data-testid={surface}>loading</div>
    }
    const { ChatView } = selected.module
    return (
      <div data-testid={surface}>
        <ChatView {...props} />
      </div>
    )
  }

  render(
    <>
      <ChatReleaseControllerBridge />
      <Chat surface="tab" />
      <Chat surface="avatar" />
    </>
  )
  await tick(0)
  return {
    gate,
    recheck,
    confirmationDelay: CHAT_RELEASE_CONFIRM_FALLBACK_MS,
    commit(chatOverride: boolean) {
      runtime.chatOverride = chatOverride
      act(() =>
        window.dispatchEvent(new CustomEvent('quirky:local-chat', { detail: chatOverride }))
      )
    }
  }
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function expectView(surface: ChatViewSurface, name: string): void {
  expect(screen.getByTestId(surface).textContent).toBe(name)
}

function signedStyle(releaseId: string): HTMLLinkElement {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.dataset.chatRelease = releaseId
  link.media = 'not all'
  document.head.append(link)
  return link
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  Reflect.deleteProperty(window, 'api')
})

afterEach(() => {
  cleanup()
  disposeGate?.()
  disposeGate = undefined
  for (const link of document.head.querySelectorAll('link[data-chat-release]')) {
    link.remove()
  }
  Reflect.deleteProperty(window, 'api')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('local Chat presentation', () => {
  it('replaces both signed surfaces and their styles, then restores the latest distinct Avatar provider', async () => {
    const active = release('signed-tab')
    const avatar = release('signed-avatar')
    const newerAvatar = release('new-avatar')
    const { publish } = signedApi(status({ effective: active, avatarOverride: avatar }))
    const activeCss = signedStyle(active.releaseId)
    const avatarCss = signedStyle(avatar.releaseId)
    const newerCss = signedStyle(newerAvatar.releaseId)
    const companion = await mount()
    expectView('tab', active.releaseId)
    expectView('avatar', avatar.releaseId)
    expect(activeCss.media).toBe('')
    expect(avatarCss.media).toBe('')

    await companion.gate?.check()
    companion.commit(true)
    expectView('tab', 'bundled')
    expectView('avatar', 'bundled')
    expect(activeCss.media).toBe('not all')
    expect(avatarCss.media).toBe('not all')

    act(() => publish(status({ effective: active, avatarOverride: newerAvatar })))
    await tick(0)
    expectView('avatar', 'bundled')
    expect(newerCss.media).toBe('not all')
    companion.commit(false)
    expectView('tab', active.releaseId)
    expectView('avatar', newerAvatar.releaseId)
    expect(activeCss.media).toBe('')
    expect(newerCss.media).toBe('')
  })

  it('does not start or confirm a hidden candidate and trials it normally after detach', async () => {
    const candidate = release('candidate')
    const { api } = signedApi(status({ candidate }))
    const companion = await mount({ local: true })
    expectView('tab', 'bundled')
    await tick(companion.confirmationDelay)
    expect(api.beginTrial).not.toHaveBeenCalled()
    expect(api.confirmTrial).not.toHaveBeenCalled()

    companion.commit(false)
    await tick(0)
    expect(api.beginTrial).toHaveBeenCalledWith(candidate.releaseId)
    expectView('tab', candidate.releaseId)
    await tick(companion.confirmationDelay)
    expect(api.confirmTrial).toHaveBeenCalledWith(candidate.releaseId)
  })

  it('blocks takeover while a signed trial request is in flight, before main publishes it', async () => {
    const candidate = release('candidate')
    const initial = status({ candidate })
    const { api, publish } = signedApi(initial)
    const pending = Promise.withResolvers<ChatReleaseStatus>()
    api.beginTrial.mockReturnValueOnce(pending.promise)
    const companion = await mount()
    expect(api.beginTrial).toHaveBeenCalledOnce()
    await expect(companion.gate?.check()).rejects.toThrow('signed Chat release trial')

    const trial = status({ effective: candidate, trial: candidate })
    act(() => {
      publish(trial)
      pending.resolve(trial)
    })
    await tick(0)
    await expect(companion.gate?.check()).rejects.toThrow('signed Chat release trial')
    expectView('tab', candidate.releaseId)
  })

  it('makes a manually opened signed trial visible instead of confirming behind a local view', async () => {
    const restored = release('previous-release')
    const { api, publish } = signedApi(status())
    const companion = await mount({ local: true })
    act(() => publish(status({ effective: restored, trial: restored })))
    await tick(0)
    await expect(companion.gate?.check()).rejects.toThrow('signed Chat release trial')
    expect(companion.recheck).toHaveBeenCalledOnce()
    expectView('tab', restored.releaseId)
    expectView('avatar', restored.releaseId)
    expect(api.confirmTrial).not.toHaveBeenCalled()

    await tick(companion.confirmationDelay)
    expect(api.confirmTrial).toHaveBeenCalledWith(restored.releaseId)
    expect(companion.recheck).toHaveBeenCalledTimes(2)
  })

  it('does not let a renderer event take over the signed view in a stock desktop window', async () => {
    const active = release('signed-tab')
    const avatar = release('signed-avatar')
    signedApi(status({ effective: active, avatarOverride: avatar }))
    const stock = await mount({ companion: false })
    stock.commit(true)
    expectView('tab', active.releaseId)
    expectView('avatar', avatar.releaseId)
  })
})
