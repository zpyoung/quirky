// @vitest-environment happy-dom

import { parsePanelView } from './plugin-panel-view'
import type * as PanelWatchdogModule from './plugin-panel-watchdog'
import type { PanelWatchdogOptions } from './plugin-panel-watchdog'

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivePluginPanel, PluginPanelsFetchStatus } from '@/store/plugin-panels'

vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'fr-CA' },
  translate: (_key: string, fallback: string) => fallback
}))

const { usePluginPanelsMock, setPanelHealthMock, panelCatalogState } = vi.hoisted(() => {
  const panelCatalogState: { fetchStatus: PluginPanelsFetchStatus } = { fetchStatus: 'ready' }
  return {
    usePluginPanelsMock: vi.fn<() => ActivePluginPanel[]>(() => []),
    setPanelHealthMock: vi.fn(),
    panelCatalogState
  }
})

const { watchdogStartMock, watchdogStopMock, watchdogCallbacks } = vi.hoisted(() => ({
  watchdogStartMock: vi.fn(),
  watchdogStopMock: vi.fn(),
  watchdogCallbacks: { onUnresponsive: null as (() => void) | null, useRealWatchdog: false }
}))

vi.mock('@/store/plugin-panels', () => ({
  usePluginPanels: usePluginPanelsMock,
  usePluginPanelsStore: (
    selector: (state: {
      setPanelHealth: typeof setPanelHealthMock
      fetchStatus: PluginPanelsFetchStatus
    }) => unknown
  ) => selector({ setPanelHealth: setPanelHealthMock, fetchStatus: panelCatalogState.fetchStatus })
}))

vi.mock('@/lib/plugin-capture-offer', () => ({
  panelCaptures: () => undefined,
  panelAgentSessions: () => undefined
}))

vi.mock('./plugin-panel-watchdog', async (importOriginal) => {
  const actual = await importOriginal<typeof PanelWatchdogModule>()
  return {
    ...actual,
    createPanelWatchdog: (options: PanelWatchdogOptions) => {
      watchdogCallbacks.onUnresponsive = options.onUnresponsive
      if (watchdogCallbacks.useRealWatchdog) {
        return actual.createPanelWatchdog(options)
      }
      return {
        start: watchdogStartMock,
        stop: watchdogStopMock,
        handlePong: vi.fn()
      }
    }
  }
})

import PluginPanel from './PluginPanel'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const dashboardPanel: ActivePluginPanel = {
  id: 'dashboard',
  title: 'Dashboard',
  icon: 'gauge',
  tabKey: 'plugin:quirky-samples.my-plugin/dashboard',
  pluginKey: 'quirky-samples.my-plugin',
  pluginName: 'My Plugin'
}

let container: HTMLDivElement
let root: Root
const readPanelEntryMock = vi.fn()
const panelActionMock = vi.fn()
const SESSION_TOKEN = 's'.repeat(43)
const REFRESHED_SESSION_TOKEN = 'r'.repeat(43)
let pluginChangedListener: (() => void) | null

function waitForHappyDomTasks(): Promise<void> {
  return (
    window as unknown as { happyDOM: { waitUntilComplete: () => Promise<void> } }
  ).happyDOM.waitUntilComplete()
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  readPanelEntryMock.mockReset()
  panelActionMock.mockReset()
  panelActionMock.mockResolvedValue({ ok: true, value: { delivered: true } })
  watchdogStartMock.mockReset()
  watchdogStopMock.mockReset()
  watchdogCallbacks.onUnresponsive = null
  watchdogCallbacks.useRealWatchdog = false
  setPanelHealthMock.mockReset()
  panelCatalogState.fetchStatus = 'ready'
  document.documentElement.classList.remove('dark')
  pluginChangedListener = null
  usePluginPanelsMock.mockReturnValue([dashboardPanel])
  globalThis.window.api = {
    plugins: {
      readPanelEntry: readPanelEntryMock,
      panelAction: panelActionMock,
      onChanged: (listener: () => void) => {
        pluginChangedListener = listener
        return vi.fn()
      }
    }
  } as unknown as Window['api']
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function renderPanel(tabKey: string): Promise<void> {
  await act(async () => {
    root.render(<PluginPanel tabKey={tabKey} />)
  })
}

describe('PluginPanel', () => {
  it('drops oversized UTF-8 state and remounts identical HTML when the grant changes', async () => {
    expect(
      parsePanelView(JSON.stringify({ version: 1, value: 'a'.repeat(32 * 1024 - 24) }))?.version
    ).toBe(1)
    expect(parsePanelView(JSON.stringify({ version: 1, value: '€'.repeat(12000) }))).toBeNull()
    expect(parsePanelView('{"version":0,"value":true}')).toBeNull()
    const html = '<h1>Private</h1>'
    readPanelEntryMock.mockResolvedValue({ html, sessionToken: SESSION_TOKEN, viewScope: 'first' })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
    const initial = container.querySelector('iframe')
    expect(initial).not.toBeNull()
    readPanelEntryMock.mockResolvedValue({
      html,
      sessionToken: REFRESHED_SESSION_TOKEN,
      viewScope: 'other'
    })
    await act(async () => {
      pluginChangedListener?.()
      await waitForHappyDomTasks()
    })
    expect(container.querySelector('iframe')).not.toBe(initial)
    expect(watchdogStartMock).toHaveBeenCalledTimes(2)
  })

  it('renders the panel HTML in a scripts-only sandboxed iframe', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })

    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')

    const initialIframe = container.querySelector('iframe')
    expect(initialIframe).not.toBeNull()
    expect(readPanelEntryMock).toHaveBeenCalledWith({
      pluginKey: 'quirky-samples.my-plugin',
      panelId: 'dashboard'
    })
    expect(initialIframe?.getAttribute('srcdoc')).toContain('<h1>Hello plugin</h1>')
    expect(initialIframe?.getAttribute('title')).toBe('Dashboard')
    expect(initialIframe?.getAttribute('name')).toBe(
      'quirky-plugin-panel:plugin:quirky-samples.my-plugin/dashboard'
    )
    // Why: allow-same-origin would let plugin HTML reach the app DOM/storage;
    // the sandbox must stay scripts-only.
    expect(initialIframe?.getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('restarts the watchdog after a dev reload replaces the panel document', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })

    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')

    const iframe = container.querySelector('iframe')
    expect(iframe).not.toBeNull()
    expect(watchdogStartMock).toHaveBeenCalledTimes(1)

    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Reloaded plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await act(async () => {
      pluginChangedListener?.()
      await waitForHappyDomTasks()
    })

    const reloadedIframe = container.querySelector('iframe')
    expect(reloadedIframe).not.toBe(iframe)
    expect(reloadedIframe?.getAttribute('srcdoc')).toContain('Reloaded plugin')
    expect(watchdogStopMock).toHaveBeenCalledTimes(1)
    expect(watchdogStartMock).toHaveBeenCalledTimes(2)
  })

  it('remounts with fresh host theme tokens when the app theme changes', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<html class="__QUIRKY_COLOR_SCHEME__" lang="__QUIRKY_PANEL_LANGUAGE__"><head><style>:root{/*__QUIRKY_PANEL_TOKENS__*/}</style></head>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
    const lightFrame = container.querySelector('iframe')
    expect(lightFrame?.getAttribute('srcdoc')).toContain('<html class="light" lang="fr">')

    await act(async () => {
      document.documentElement.classList.add('dark')
      await waitForHappyDomTasks()
    })

    const darkFrame = container.querySelector('iframe')
    expect(darkFrame).not.toBe(lightFrame)
    expect(darkFrame?.getAttribute('srcdoc')).toContain('<html class="dark" lang="fr">')
  })

  it('rebinds a refreshed session without remounting unchanged panel HTML', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
    const iframe = container.querySelector('iframe')
    expect(iframe).not.toBeNull()
    expect(watchdogStartMock).toHaveBeenCalledTimes(1)

    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: REFRESHED_SESSION_TOKEN
    })
    await act(async () => {
      pluginChangedListener?.()
      await waitForHappyDomTasks()
    })

    expect(container.querySelector('iframe')).toBe(iframe)
    expect(watchdogStopMock).not.toHaveBeenCalled()
    expect(watchdogStartMock).toHaveBeenCalledTimes(1)

    const event = new MessageEvent('message', {
      data: {
        type: 'quirky-panel-action',
        requestId: 'request-one',
        action: 'notifications.show',
        params: { title: 'Hello' }
      }
    })
    Object.defineProperty(event, 'source', { value: iframe?.contentWindow })
    await act(async () => {
      window.dispatchEvent(event)
      await waitForHappyDomTasks()
    })
    expect(panelActionMock).toHaveBeenCalledWith({
      sessionToken: REFRESHED_SESSION_TOKEN,
      action: 'notifications.show',
      params: { title: 'Hello' }
    })
  })

  it('ignores an obsolete panel reload that finishes after a newer one', async () => {
    readPanelEntryMock.mockResolvedValueOnce({
      html: '<h1>Initial plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')

    let resolveObsolete!: (entry: null) => void
    let resolveCurrent!: (entry: { html: string; sessionToken: string }) => void
    readPanelEntryMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveObsolete = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCurrent = resolve
          })
      )

    await act(async () => {
      pluginChangedListener?.()
      pluginChangedListener?.()
      resolveCurrent({
        html: '<h1>Current plugin</h1>',
        sessionToken: REFRESHED_SESSION_TOKEN
      })
      await waitForHappyDomTasks()
    })
    await act(async () => {
      resolveObsolete(null)
      await waitForHappyDomTasks()
    })

    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain('Current plugin')
    expect(container.textContent).not.toContain('could not be loaded')
  })

  it('shows an error state when the panel entry cannot be read', async () => {
    readPanelEntryMock.mockResolvedValue(null)

    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')

    expect(container.querySelector('iframe')).toBeNull()
    expect(container.textContent).toContain('The plugin panel could not be loaded.')
  })

  it('recovers from a transient read failure with byte-identical HTML', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
    const initialFrame = container.querySelector('iframe')

    readPanelEntryMock.mockResolvedValueOnce(null)
    await act(async () => {
      pluginChangedListener?.()
      await waitForHappyDomTasks()
    })
    expect(container.textContent).toContain('could not be loaded')

    readPanelEntryMock.mockResolvedValueOnce({
      html: '<h1>Hello plugin</h1>',
      sessionToken: REFRESHED_SESSION_TOKEN
    })
    await act(async () => {
      pluginChangedListener?.()
      await waitForHappyDomTasks()
    })

    expect(container.querySelector('iframe')).not.toBe(initialFrame)
    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain('Hello plugin')
    expect(setPanelHealthMock).toHaveBeenLastCalledWith(
      'plugin:quirky-samples.my-plugin/dashboard',
      'healthy'
    )
  })

  it.each([500, 30_000])(
    'retains a panel hidden for %i ms and only suspends it after a fresh visible deadline',
    async (hiddenMs) => {
      vi.useFakeTimers()
      watchdogCallbacks.useRealWatchdog = true
      let notifyVisibility: (visible: boolean) => void = () => {
        throw new Error('panel visibility observer was not installed')
      }
      const disconnect = vi.fn()
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
            notifyVisibility = (visible) => callback([{ isIntersecting: visible }])
          }
          observe = vi.fn()
          disconnect = disconnect
        }
      )
      readPanelEntryMock.mockResolvedValue({
        html: '<h1>Hello plugin</h1>',
        sessionToken: SESSION_TOKEN
      })
      await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
      const iframe = container.querySelector('iframe')
      expect(iframe).not.toBeNull()
      await act(async () => {
        iframe?.dispatchEvent(new Event('load'))
      })

      await act(async () => {
        vi.advanceTimersByTime(4_000)
        container.style.display = 'none'
        notifyVisibility(false)
        vi.advanceTimersByTime(hiddenMs)
      })
      expect(container.querySelector('iframe')).toBe(iframe)
      expect(setPanelHealthMock).not.toHaveBeenCalledWith(
        'plugin:quirky-samples.my-plugin/dashboard',
        'error'
      )

      await act(async () => {
        container.style.display = ''
        notifyVisibility(true)
        vi.advanceTimersByTime(4_000)
        const pong = new MessageEvent('message', {
          data: { type: 'quirky-panel-pong', pingId: 1 }
        })
        Object.defineProperty(pong, 'source', { value: iframe?.contentWindow })
        window.dispatchEvent(pong)
        vi.advanceTimersByTime(5_000)
      })
      expect(container.querySelector('iframe')).toBe(iframe)
      expect(readPanelEntryMock).toHaveBeenCalledTimes(1)

      await act(async () => {
        vi.advanceTimersByTime(6_000)
      })
      expect(container.querySelector('iframe')).toBeNull()
      expect(container.textContent).toContain('stopped responding and was suspended')
      expect(disconnect).toHaveBeenCalledOnce()
    }
  )

  it('tells the panel frame when its tab is hidden and shown again', async () => {
    let notify: (entries: { isIntersecting: boolean }[]) => void = () => {
      throw new Error('panel visibility observer was not installed')
    }
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          notify = callback
        }
        observe = vi.fn()
        disconnect = vi.fn()
      }
    )
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
    const iframe = container.querySelector('iframe')
    await act(async () => {
      iframe?.dispatchEvent(new Event('load'))
    })
    const frameWindow = iframe?.contentWindow
    if (!frameWindow) {
      throw new Error('panel frame has no window')
    }
    const postMessage = vi.spyOn(frameWindow, 'postMessage').mockImplementation(() => {})
    const message = (topic: string) => [
      { type: 'quirky-panel-push', pushes: [{ kind: 'publish', topic, data: null }] },
      '*'
    ]
    const hidden = message('quirky.hidden')
    const shown = message('quirky.shown')

    notify([{ isIntersecting: true }])
    expect(postMessage).not.toHaveBeenCalled()

    notify([{ isIntersecting: false }])
    notify([{ isIntersecting: false }])
    notify([{ isIntersecting: true }])
    expect(postMessage.mock.calls).toEqual([hidden, shown])

    // one batch can hold both switches when the tab is left and reopened quickly
    notify([{ isIntersecting: false }, { isIntersecting: true }])
    expect(postMessage.mock.calls).toEqual([hidden, shown, hidden, shown])
  })

  it('publishes watchdog suspension to host-owned panel health state', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')

    await act(async () => watchdogCallbacks.onUnresponsive?.())

    expect(setPanelHealthMock).toHaveBeenCalledWith(
      'plugin:quirky-samples.my-plugin/dashboard',
      'error'
    )
    expect(container.textContent).toContain('stopped responding and was suspended')
  })

  it('keeps a watchdog error published when navigation unmounts the failed panel', async () => {
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Hello plugin</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel('plugin:quirky-samples.my-plugin/dashboard')
    setPanelHealthMock.mockClear()
    await act(async () => watchdogCallbacks.onUnresponsive?.())

    await act(async () => root.render(<div>Explorer</div>))

    expect(setPanelHealthMock).toHaveBeenCalledTimes(1)
    expect(setPanelHealthMock).toHaveBeenCalledWith(
      'plugin:quirky-samples.my-plugin/dashboard',
      'error'
    )
  })

  it('replaces the open Issues document with recovery status until the catalog returns', async () => {
    const issuesPanel: ActivePluginPanel = {
      id: 'home',
      title: 'Issues',
      tabKey: 'plugin:quirky.issues/home',
      pluginKey: 'quirky.issues',
      pluginName: 'Issues'
    }
    usePluginPanelsMock.mockReturnValue([issuesPanel])
    readPanelEntryMock.mockResolvedValue({
      html: '<h1>Issues</h1>',
      sessionToken: SESSION_TOKEN
    })
    await renderPanel(issuesPanel.tabKey)
    const initialFrame = container.querySelector('iframe')
    expect(initialFrame).not.toBeNull()

    usePluginPanelsMock.mockReturnValue([])
    panelCatalogState.fetchStatus = 'error'
    await renderPanel(issuesPanel.tabKey)

    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Plugins could not be loaded. Quirky is trying again.'
    )
    expect(container.textContent).not.toContain('This plugin panel is no longer available.')
    expect(readPanelEntryMock).toHaveBeenCalledOnce()

    usePluginPanelsMock.mockReturnValue([issuesPanel])
    panelCatalogState.fetchStatus = 'ready'
    await renderPanel(issuesPanel.tabKey)

    expect(container.querySelector('iframe')).not.toBeNull()
    expect(container.querySelector('iframe')).not.toBe(initialFrame)
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(readPanelEntryMock).toHaveBeenCalledTimes(2)
  })

  it('shows an unavailable state for a tab whose plugin is gone', async () => {
    usePluginPanelsMock.mockReturnValue([])

    await renderPanel('plugin:quirky-samples.removed-plugin/dashboard')

    expect(readPanelEntryMock).not.toHaveBeenCalled()
    expect(container.textContent).toContain('This plugin panel is no longer available.')
  })

  it('treats a malformed plugin tab key as unavailable', async () => {
    await renderPanel('plugin:not-a-valid-key')

    expect(readPanelEntryMock).not.toHaveBeenCalled()
    expect(container.textContent).toContain('This plugin panel is no longer available.')
  })
})
