// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { linkFound, linksPlugin } from '@/components/cmd-j/plugin-search.test-fixture'
import { makeWorktree } from '@/components/worktree-jump-palette-test-fixtures'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { readPluginSearchSources } from '../../../shared/plugins/plugin-search'
import { ensurePluginTab } from './ensure-plugin-tab'
import type * as EnsurePluginTab from './ensure-plugin-tab'
import { openPluginSearchResult, type PluginSearchResult } from './open-plugin-search-result'
import { attachPanelNavigation } from './plugin-panel-navigation'
import { activateAndRevealWorkspace } from './worktree-activation'

vi.mock('./worktree-activation', () => ({ activateAndRevealWorkspace: vi.fn() }))
vi.mock('./ensure-plugin-tab', async (importOriginal) => ({
  ...(await importOriginal<typeof EnsurePluginTab>()),
  ensurePluginTab: vi.fn(() => 'remote-tab')
}))

const [source] = readPluginSearchSources([linksPlugin])
const remoteResult: PluginSearchResult = {
  source,
  hostId: 'runtime:studio',
  hostLabel: 'Studio',
  item: linkFound('Guide')
}
const target = {
  slotId: 'links',
  projectKey: 'project:repo:repo-1',
  resourceId: 'quirky://links/one'
}
const activate = vi.mocked(activateAndRevealWorkspace)

beforeEach(() => {
  vi.mocked(ensurePluginTab).mockClear()
  activate.mockReset()
})
afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  usePluginPanelsStore.setState(usePluginPanelsStore.getInitialState(), true)
})

it("opens a paired host's result in that host's latest workspace and sends it the route", () => {
  activate.mockReturnValue({ primaryTabId: null })
  const workspaces = [
    makeWorktree('mac', 'Mac', { hostId: 'local', lastActivityAt: 9 }),
    makeWorktree('older', 'Older', { hostId: 'runtime:studio', lastActivityAt: 1 }),
    makeWorktree('newer', 'Newer', { hostId: 'runtime:studio', lastActivityAt: 2 })
  ]
  expect(openPluginSearchResult(remoteResult, workspaces)).toBe('opened')
  expect(activate).toHaveBeenCalledWith('newer', { executionHostId: 'runtime:studio' })
  expect(ensurePluginTab).toHaveBeenCalledWith(
    'newer',
    expect.stringContaining('plugin:acme.links/main'),
    { executionHostId: 'runtime:studio', label: 'Saved links' }
  )
  const send = vi.fn()
  attachPanelNavigation({ tabId: 'remote-tab', generation: 'first' }, send)()
  expect(send).toHaveBeenCalledWith(target)
})

it('stays in the open workspace when it was opened by its SSH host id', () => {
  activate.mockReturnValue({ primaryTabId: null })
  useAppStore.setState({ activeWorktreeId: 'open', activeWorkspaceExecutionHostId: 'ssh:box' })
  const onStudio = { hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'studio' } as const
  const workspaces = [
    makeWorktree('open', 'Open', { ...onStudio, lastActivityAt: 1 }),
    makeWorktree('newer', 'Newer', { ...onStudio, lastActivityAt: 2 })
  ]
  expect(openPluginSearchResult(remoteResult, workspaces)).toBe('opened')
  expect(activate).toHaveBeenCalledWith('open', { executionHostId: 'runtime:studio' })
})

it('asks for a workspace when the host has none open', () => {
  expect(openPluginSearchResult(remoteResult, [makeWorktree('mac', 'Mac')])).toBe('no-workspace')
  expect(openPluginSearchResult({ ...remoteResult, hostId: 'local' }, [])).toBe('no-workspace')
  expect(ensurePluginTab).not.toHaveBeenCalled()
})

it('refuses a local result from a plugin that changed since the search', () => {
  useAppStore.setState({ activeWorktreeId: 'mac' })
  usePluginPanelsStore.setState({ plugins: [{ ...linksPlugin, generation: 'second' }] })
  expect(openPluginSearchResult({ ...remoteResult, hostId: 'local' }, [])).toBe('unavailable')
})
