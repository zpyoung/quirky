// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { usePluginApprovalRequest } from '../settings/plugin-approval-request'
import {
  clickElement,
  findButton,
  renderNode,
  unmountRendered
} from '../settings/plugin-approval-test-dom'
import { PluginMainTab } from './PluginMainTab'

vi.mock('../right-sidebar/PluginPanel', () => ({ default: () => <div>plugin frame</div> }))

const initialAppState = useAppStore.getState()
const initialPanelsState = usePluginPanelsStore.getState()

function bundledPlugin(name: string, id: string): PluginHostListEntry {
  return {
    pluginKey: `quirky.${id}`,
    consentFingerprint: `${id}-update`,
    name,
    version: '1.0.0',
    publisher: 'quirky',
    status: 'idle',
    needsReconsent: false,
    isDev: false,
    official: true,
    bundled: true,
    capabilities: [],
    panels: [
      {
        id: 'main',
        title: name,
        tabKey: `plugin:quirky.${id}/main`,
        location: 'main'
      }
    ],
    commands: [],
    hasWorker: true,
    restarts: 0
  }
}

const setEnabled = vi.fn()

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { plugins: { setEnabled } }
  })
})

afterEach(() => {
  unmountRendered()
  vi.resetAllMocks()
  useAppStore.setState(initialAppState, true)
  usePluginPanelsStore.setState(initialPanelsState, true)
  usePluginApprovalRequest.setState({ request: null, consentPluginKey: null })
  Reflect.deleteProperty(window, 'api')
})

async function renderTab(entry: PluginHostListEntry): Promise<void> {
  usePluginPanelsStore.setState({ plugins: [entry], fetchStatus: 'ready' })
  await renderNode(<PluginMainTab tabKey={entry.panels[0]!.tabKey} tabId="tab-1" />)
}

function expectReviewOpenedFor(pluginKey: string): void {
  expect(usePluginApprovalRequest.getState().consentPluginKey).toBe(pluginKey)
  expect(useAppStore.getState().activeView).toBe('settings')
  expect(useAppStore.getState().settingsNavigationTarget).toEqual({
    pane: 'plugins',
    repoId: null,
    sectionId: 'plugins'
  })
}

describe('a plugin tab whose plugin is not running', () => {
  // Needs you said "Issues is paused until you review its update" while the tab said "Issues is disabled".
  it.each([
    ['Issues', 'issues'],
    ['Workstreams', 'workstreams']
  ])('sends %s, paused for its update review, to that review', async (name, id) => {
    const entry = { ...bundledPlugin(name, id), status: 'pending' as const, needsReconsent: true }
    await renderTab(entry)

    expect(document.body.textContent).toContain(`${name} is waiting for your review`)
    expect(document.body.textContent).not.toContain(`${name} is disabled`)
    expect(document.body.textContent).toContain(
      'It was updated since you last approved it. Review the update to show this tab.'
    )
    await clickElement(findButton('Review'))

    expectReviewOpenedFor(entry.pluginKey)
    expect(setEnabled).not.toHaveBeenCalled()
  })

  it('sends a plugin that was never approved to its first review', async () => {
    const entry = { ...bundledPlugin('Issues', 'issues'), status: 'pending' as const }
    await renderTab(entry)

    expect(document.body.textContent).toContain('Review what it asks for to turn it on')
    await clickElement(findButton('Review'))

    expectReviewOpenedFor(entry.pluginKey)
    expect(setEnabled).not.toHaveBeenCalled()
  })

  it('turns a plugin the person switched off back on without a review when none is due', async () => {
    const entry = { ...bundledPlugin('Issues', 'issues'), status: 'disabled' as const }
    setEnabled.mockResolvedValue([{ ...entry, status: 'idle' }])
    await renderTab(entry)

    await clickElement(findButton('Enable'))

    expect(setEnabled).toHaveBeenCalledWith({ pluginKey: entry.pluginKey, enabled: true })
    expect(usePluginApprovalRequest.getState().consentPluginKey).toBeNull()
    expect(useAppStore.getState().activeView).not.toBe('settings')
  })

  it('takes a switched-off plugin to its review when enabling leaves it waiting for one', async () => {
    const entry = {
      ...bundledPlugin('Workstreams', 'workstreams'),
      status: 'disabled' as const,
      needsReconsent: true
    }
    setEnabled.mockResolvedValue([{ ...entry, status: 'pending' }])
    await renderTab(entry)

    await clickElement(findButton('Enable'))

    expect(setEnabled).toHaveBeenCalledWith({ pluginKey: entry.pluginKey, enabled: true })
    expectReviewOpenedFor(entry.pluginKey)
  })
})
