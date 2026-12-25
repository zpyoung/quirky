// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { linksPlugin } from '@/components/cmd-j/plugin-search.test-fixture'
import { makeWorktree } from '@/components/worktree-jump-palette-test-fixtures'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type * as RuntimeRpc from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { PluginHostListEntry } from '../../../preload/api-types'
import { ensurePluginTab, openPluginPanelFromHost } from './ensure-plugin-tab'
import type * as EnsurePluginTab from './ensure-plugin-tab'
import { openSystemExplorer } from './open-system-explorer'
import { attachPanelNavigation } from './plugin-panel-navigation'
import { activateAndRevealWorkspace } from './worktree-activation'

vi.mock('./worktree-activation', () => ({ activateAndRevealWorkspace: vi.fn() }))
vi.mock('./ensure-plugin-tab', async (importOriginal) => ({
  ...(await importOriginal<typeof EnsurePluginTab>()),
  ensurePluginTab: vi.fn(() => 'remote-tab'),
  openPluginPanelFromHost: vi.fn()
}))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpc>()),
  callRuntimeRpc: vi.fn()
}))

const place = { projectKey: 'project:app', resourceId: `context:${'a'.repeat(32)}` }
const slot = { ...place, slotId: 'explorer-workspace' }
const studio = { kind: 'environment', environmentId: 'studio' } as const

const explorerPlugin = (over: Partial<PluginHostListEntry> = {}): PluginHostListEntry => ({
  ...linksPlugin,
  pluginKey: 'quirky.code-intelligence',
  name: 'Code Intelligence',
  panels: [
    {
      id: 'explorer',
      title: 'System Explorer',
      tabKey: 'plugin:quirky.code-intelligence/explorer',
      location: 'main'
    }
  ],
  slots: [
    {
      id: 'explorer-workspace',
      location: 'workspace',
      icon: 'list',
      when: 'workspace',
      title: 'System Explorer',
      command: 'explorer.open',
      panel: 'explorer'
    }
  ],
  ...over
})

beforeEach(() => {
  vi.mocked(ensurePluginTab).mockClear()
  vi.mocked(openPluginPanelFromHost).mockClear()
  vi.mocked(activateAndRevealWorkspace).mockReset().mockReturnValue({ primaryTabId: null })
  vi.mocked(callRuntimeRpc).mockReset()
  useAppStore.setState({
    activeWorktreeId: 'mac',
    allWorktrees: () => [
      makeWorktree('mac', 'Mac', { hostId: 'local', lastActivityAt: 9 }),
      makeWorktree('there', 'There', { hostId: 'runtime:studio', lastActivityAt: 1 })
    ]
  })
})
afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
})

it('opens a comparison on the host that made it, also when this computer has the plugin', async () => {
  usePluginPanelsStore.setState({ plugins: [explorerPlugin()] })
  vi.mocked(callRuntimeRpc).mockResolvedValue([
    linksPlugin,
    explorerPlugin({ generation: 'there' })
  ])
  await expect(openSystemExplorer(studio, place)).resolves.toBe(true)
  expect(callRuntimeRpc).toHaveBeenCalledWith(studio, 'plugins.list')
  expect(openPluginPanelFromHost).not.toHaveBeenCalled()
  expect(ensurePluginTab).toHaveBeenCalledWith(
    'there',
    expect.stringContaining('plugin:quirky.code-intelligence/explorer'),
    { executionHostId: 'runtime:studio', label: 'System Explorer' }
  )
  const send = vi.fn()
  attachPanelNavigation({ tabId: 'remote-tab', generation: 'there' }, send)()
  expect(send).toHaveBeenCalledWith(slot)
})

it('opens a comparison of this computer without asking a host', async () => {
  usePluginPanelsStore.setState({ plugins: [explorerPlugin()] })
  await expect(openSystemExplorer({ kind: 'local' }, place)).resolves.toBe(true)
  expect(openPluginPanelFromHost).toHaveBeenCalledWith('quirky.code-intelligence', 'explorer', slot)
  expect(callRuntimeRpc).not.toHaveBeenCalled()
})

it.each([
  ['is offline', () => Promise.reject(new Error('offline'))],
  ['has no explorer', async () => [linksPlugin]],
  ['has an explorer without a place to send it', async () => [explorerPlugin({ slots: [] })]]
])('says so when the host %s', async (_name, answer) => {
  vi.mocked(callRuntimeRpc).mockImplementation(answer)
  await expect(openSystemExplorer(studio, place)).resolves.toBe(false)
  expect(ensurePluginTab).not.toHaveBeenCalled()
})
