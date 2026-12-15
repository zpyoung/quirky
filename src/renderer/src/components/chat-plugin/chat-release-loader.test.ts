// @vitest-environment happy-dom

import type { Window as HappyDomWindow } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  abandonChatReleaseLoad,
  applyChatReleaseStyles,
  loadChatRelease,
  unloadChatReleaseStyles
} from './chat-release-loader'

const mocks = vi.hoisted(() => ({
  missing: vi.fn((): string[] => [])
}))

vi.mock('./chat-host-module-registry', () => ({
  installChatHostModuleRegistry: () => ({ missing: mocks.missing })
}))

const CSS = 'quirky-chat-release://release/rel-1/chat.css'
const URL_OK =
  'data:text/javascript,export const chatViewModule = { contract: 1, ChatView() { return null } }'
const URL_BAD =
  'data:text/javascript,export const chatViewModule = { contract: 2, ChatView() { return null } }'

function entry(overrides: Partial<Parameters<typeof loadChatRelease>[0]> = {}) {
  return { releaseId: 'rel-1', url: URL_OK, styles: [CSS], requires: {}, ...overrides }
}

function releaseLinks(): HTMLLinkElement[] {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[data-chat-release]')]
}

function isHappyDomWindow(candidate: unknown): candidate is HappyDomWindow {
  return typeof candidate === 'object' && candidate !== null && 'happyDOM' in candidate
}

beforeEach(() => {
  if (!isHappyDomWindow(window)) {
    throw new Error('expected the happy-dom environment')
  }
  window.happyDOM.settings.disableCSSFileLoading = true
  window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
  mocks.missing.mockReturnValue([])
})

afterEach(() => {
  unloadChatReleaseStyles('rel-1')
  document.head.innerHTML = ''
  vi.clearAllMocks()
})

describe('loadChatRelease', () => {
  it('never imports a release whose host modules are missing', async () => {
    mocks.missing.mockReturnValue(['react#useFoo'])

    const result = await loadChatRelease(
      entry({ url: 'quirky-chat-release://release/never/chat.mjs' })
    )

    expect(result).toEqual({
      ok: false,
      reason: 'incompatible-host',
      detail: 'Host modules missing: react#useFoo'
    })
    expect(releaseLinks()).toHaveLength(0)
  })

  it('downloads the stylesheet without applying it, then applies it on request', async () => {
    const result = await loadChatRelease(entry())

    expect(result.ok).toBe(true)
    expect(releaseLinks()).toHaveLength(1)
    expect(releaseLinks()[0].media).toBe('not all')

    applyChatReleaseStyles('rel-1')
    expect(releaseLinks()[0].hasAttribute('media')).toBe(false)
  })

  it('removes the stylesheet when the module is not a contract 1 view', async () => {
    const result = await loadChatRelease(entry({ url: URL_BAD }))

    expect(result).toMatchObject({ ok: false, reason: 'load-error' })
    expect(releaseLinks()).toHaveLength(0)
  })

  it('skips the import and removes its stylesheet when abandoned mid-load', async () => {
    const pending = loadChatRelease(entry())
    abandonChatReleaseLoad('rel-1')

    const result = await pending

    expect(result).toMatchObject({ ok: false, reason: 'load-error' })
    expect(releaseLinks()).toHaveLength(0)
  })

  it('keeps the stylesheet of a newer load when an abandoned one ends', async () => {
    const stale = loadChatRelease(entry())
    abandonChatReleaseLoad('rel-1')
    const fresh = loadChatRelease(entry())

    const [staleResult, freshResult] = await Promise.all([stale, fresh])

    expect(staleResult.ok).toBe(false)
    expect(freshResult.ok).toBe(true)
    expect(releaseLinks()).toHaveLength(1)
  })
})

describe('unloadChatReleaseStyles', () => {
  it('removes only the named release', () => {
    for (const id of ['rel-1', 'rel-2']) {
      const link = document.createElement('link')
      link.dataset.chatRelease = id
      document.head.append(link)
    }

    unloadChatReleaseStyles('rel-1')

    expect(releaseLinks().map((link) => link.dataset.chatRelease)).toEqual(['rel-2'])
  })
})
