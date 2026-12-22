// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../../preload/api-types'

const { createUnifiedTab, capturePanelView } = vi.hoisted(() => ({
  createUnifiedTab: vi.fn(),
  capturePanelView: vi.fn()
}))

vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'en' },
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ activeWorktreeId: null, createUnifiedTab }) }
}))
vi.mock('@/lib/plugin-command-selection', () => ({ pluginCommandSelection: () => undefined }))
vi.mock('../right-sidebar/plugin-panel-view', () => ({ capturePanelView }))
vi.mock('../right-sidebar/plugin-panel-watchdog', () => ({
  createPanelWatchdog: () => ({ start: vi.fn(), stop: vi.fn(), handlePong: vi.fn() })
}))

import { openPluginPanelCommand } from '@/lib/ensure-plugin-tab'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import PluginPanelDialog from './PluginPanelDialog'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const plugin = {
  pluginKey: 'acme.hub',
  name: 'Hub',
  status: 'idle',
  needsReconsent: false,
  generation: 'g1',
  projectScopes: ['project:one'],
  capabilities: [],
  panels: [{ id: 'main', title: 'Hub', location: 'main', tabKey: 'plugin:acme.hub/main' }],
  commands: [
    {
      id: 'new',
      title: 'New item',
      context: 'worktree',
      handler: { type: 'panel', panelId: 'main', presentation: 'dialog' },
      keybindings: []
    }
  ]
} as unknown as PluginHostListEntry

let container: HTMLDivElement
let root: Root

function Host(): React.JSX.Element | null {
  const id = usePluginPanelDialogStore((state) => state.request?.id)
  return id ? <PluginPanelDialog key={id} /> : null
}

async function settle(): Promise<void> {
  await act(async () => {
    await (
      window as unknown as { happyDOM: { waitUntilComplete: () => Promise<void> } }
    ).happyDOM.waitUntilComplete()
  })
}

async function open(): Promise<HTMLIFrameElement> {
  await act(async () => openPluginPanelCommand('acme.hub', 'main', 'new'))
  await settle()
  const frame = document.querySelector('iframe')
  if (!frame) {
    throw new Error('dialog frame missing')
  }
  return frame
}

beforeEach(async () => {
  window.api = {
    plugins: {
      readPanelEntry: vi.fn().mockResolvedValue({
        html: '<h1>Hub</h1>',
        sessionToken: 's'.repeat(43),
        viewScope: 'scope',
        generation: 'g1'
      })
    }
  } as unknown as Window['api']
  usePluginPanelDialogStore.setState({ request: null, drafts: new Map() })
  usePluginPanelsStore.getState().setPlugins([plugin])
  capturePanelView.mockResolvedValue({ version: 1, value: 'half typed' })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<Host />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('plugin panel dialog', () => {
  it('opens a dialog command without a workspace or tab, and keeps its draft', async () => {
    const first = await open()
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('New item')
    expect(createUnifiedTab).not.toHaveBeenCalled()

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'quirky-panel-close' },
          source: first.contentWindow
        })
      )
    })
    await settle()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(usePluginPanelDialogStore.getState().drafts.get('plugin:acme.hub/main')).toEqual({
      viewScope: 'scope',
      view: { version: 1, value: 'half typed' }
    })

    const posted: unknown[] = []
    // Capture phase on the document runs before the frame's own load handler posts the restore.
    const watch = (event: Event): void => {
      const frame = event.target as HTMLIFrameElement
      vi.spyOn(frame.contentWindow as Window, 'postMessage').mockImplementation((message) => {
        posted.push(message)
      })
    }
    document.addEventListener('load', watch, true)
    await open()
    document.removeEventListener('load', watch, true)

    expect(posted).toContainEqual({ type: 'quirky.view.restore', version: 1, value: 'half typed' })
  })

  it('closes when the plugin is disabled and drops its draft', async () => {
    await open()
    usePluginPanelDialogStore
      .getState()
      .drafts.set('plugin:acme.hub/main', { viewScope: 'scope', view: { version: 1, value: 'x' } })

    await act(async () => {
      usePluginPanelsStore.getState().setPlugins([{ ...plugin, status: 'disabled' }])
    })

    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(usePluginPanelDialogStore.getState().drafts.size).toBe(0)
  })
})
