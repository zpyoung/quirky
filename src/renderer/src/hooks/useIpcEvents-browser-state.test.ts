import { describe, expect, it, vi } from 'vitest'
import { resolveBrowserSessionTabTarget } from './ipc-events/browser-session-tab-target'
import {
  createHarnessStoreState,
  loadIpcEventsHarness,
  type HarnessStoreState
} from './ipc-events-test-harness'

const FAILURE = {
  browserPageId: 'page-1',
  challengeId: 'challenge-1',
  origin: 'https://selfsigned.internal',
  error: 'ERR_CERT_AUTHORITY_INVALID',
  errorCode: -202,
  canProceed: true
}

const RUNTIME_SETTINGS = { terminalFontSize: 13, activeRuntimeEnvironmentId: 'env-a' }

function remoteHandle(kind: 'client' | 'server'): Record<string, unknown> {
  return { 'page-1': { environmentId: 'env-a', remotePageId: 'r-1', placement: { kind } } }
}

async function reportCertificateFailure(store: Partial<HarnessStoreState>) {
  const setBrowserPageCertificateFailure = vi.fn()
  const harness = await loadIpcEventsHarness(
    createHarnessStoreState({ tabsByWorktree: {}, setBrowserPageCertificateFailure, ...store })
  )
  harness.useIpcEvents()
  harness.certificateFailureChanged({ browserPageId: 'page-1', failure: FAILURE })
  return setBrowserPageCertificateFailure
}

/**
 * The blanket runtime-active guard on this channel came from the streamed-only era, where a
 * connected runtime meant every browser page's state arrived through the host's tab sync. A
 * client-hosted page is a local Electron webview whose certificate challenge is raised by THIS
 * main process, so the same guard silently emptied its "Proceed Anyway" affordance.
 */
describe('browser certificate failures while a runtime environment is active', () => {
  it.each([
    {
      name: 'stores a client-hosted page failure',
      store: {
        remoteBrowserPageHandlesByPageId: remoteHandle('client'),
        settings: RUNTIME_SETTINGS
      },
      stored: true
    },
    {
      name: 'still drops a streamed page failure, whose state the host owns',
      store: {
        remoteBrowserPageHandlesByPageId: remoteHandle('server'),
        settings: RUNTIME_SETTINGS
      },
      stored: false
    },
    {
      name: 'still drops a failure for a page with no remote handle at all',
      store: { remoteBrowserPageHandlesByPageId: {}, settings: RUNTIME_SETTINGS },
      stored: false
    },
    {
      name: 'stores a local page failure when no runtime environment is active',
      store: { remoteBrowserPageHandlesByPageId: {} },
      stored: true
    }
  ])('$name', async ({ store, stored }) => {
    const setFailure = await reportCertificateFailure(store)

    expect(setFailure.mock.calls).toEqual(stored ? [['page-1', FAILURE]] : [])
  })
})

type AudioStateEvent = { browserPageId: string; audible: boolean }

// A rebuilt guest (eviction, crash recovery, client-hosted rebind) starts unmuted; main's
// registration report is the renderer's only cue to carry the tab's mute over to it. Local pages
// (e.g. floating browser tabs) still report while a remote environment is active.
describe('browser audio state', () => {
  it('re-applies a muted tab to each reporting page, even with a remote environment active', async () => {
    const setBrowserPageAudible = vi.fn()
    const setPageAudioMuted = vi.fn(() => Promise.resolve(true))
    let audioStateChanged: (event: AudioStateEvent) => void = () => {}
    const harness = await loadIpcEventsHarness(
      createHarnessStoreState({
        tabsByWorktree: {},
        remoteBrowserPageHandlesByPageId: {},
        browserPagesByWorkspace: {
          'tab-muted': [{ id: 'page-muted', workspaceId: 'tab-muted' }],
          'tab-loud': [{ id: 'page-loud', workspaceId: 'tab-loud' }]
        },
        browserAudioMutedTabIds: { 'tab-muted': true },
        setBrowserPageAudible,
        settings: { ...RUNTIME_SETTINGS, experimentalNativeChat: false }
      }),
      {
        browserApi: {
          onAudioStateChanged: (listener: (event: AudioStateEvent) => void) => {
            audioStateChanged = listener
            return () => {}
          },
          setPageAudioMuted
        }
      }
    )
    harness.useIpcEvents()

    audioStateChanged({ browserPageId: 'page-muted', audible: false })
    audioStateChanged({ browserPageId: 'page-loud', audible: true })

    expect(setBrowserPageAudible).toHaveBeenCalledWith('page-muted', false)
    expect(setBrowserPageAudible).toHaveBeenCalledWith('page-loud', true)
    expect(setPageAudioMuted).toHaveBeenCalledTimes(1)
    expect(setPageAudioMuted).toHaveBeenCalledWith({ browserPageId: 'page-muted', muted: true })
  })
})

describe('browser navigation updates', () => {
  it('commits CDP navigation URLs to the render-time cache before updating the store', async () => {
    let liveUrlDuringStoreWrite: string | null = null
    let readLiveUrl = (_browserPageId: string): string | null => null
    const setBrowserPageUrl = vi.fn((browserPageId: string) => {
      liveUrlDuringStoreWrite = readLiveUrl(browserPageId)
    })
    const updateBrowserPageState = vi.fn()
    const harness = await loadIpcEventsHarness(
      createHarnessStoreState({ tabsByWorktree: {}, setBrowserPageUrl, updateBrowserPageState })
    )
    const { clearLiveBrowserUrl, getLiveBrowserUrl } =
      await import('@/components/browser-pane/describe-page/live-browser-url-registry')
    readLiveUrl = getLiveBrowserUrl
    harness.useIpcEvents()
    const url = 'https://kagi.com/search?token=secret&q=next'

    harness.navigationUpdate({ browserPageId: 'page-1', url, title: 'Next' })

    expect(liveUrlDuringStoreWrite).toBe('https://kagi.com/search?q=next')
    expect(getLiveBrowserUrl('page-1')).toBe('https://kagi.com/search?q=next')
    expect(setBrowserPageUrl).toHaveBeenCalledWith('page-1', url)
    expect(updateBrowserPageState).toHaveBeenCalledWith('page-1', {
      title: 'Next',
      loading: false
    })
    clearLiveBrowserUrl('page-1')
  })
})

describe('resolveBrowserSessionTabTarget', () => {
  it.each([
    {
      name: 'resolves unified browser tabs to their browser workspace',
      unified: [
        {
          id: 'unified-browser',
          groupId: 'group-1',
          contentType: 'browser',
          entityId: 'browser-workspace'
        }
      ],
      tabId: 'unified-browser',
      target: {
        kind: 'unified-browser',
        unifiedTabId: 'unified-browser',
        workspaceId: 'browser-workspace',
        groupId: 'group-1'
      }
    },
    {
      name: 'resolves fallback mobile browser tabs by workspace id',
      unified: [],
      tabId: 'browser-workspace',
      target: { kind: 'fallback-browser', workspaceId: 'browser-workspace' }
    }
  ])('$name', ({ unified, tabId, target }) => {
    const state = {
      unifiedTabsByWorktree: { 'wt-1': unified },
      browserTabsByWorktree: { 'wt-1': [{ id: 'browser-workspace' }] }
    }

    expect(resolveBrowserSessionTabTarget(state as never, 'wt-1', tabId)).toEqual(target)
  })
})
