// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { openPluginSearchResult, type PluginSearchResult } from '@/lib/open-plugin-search-result'
import { readPluginSearchSources } from '../../../shared/plugins/plugin-search'
import { linkFound, linksPlugin } from './cmd-j/plugin-search.test-fixture'
import { jiraTaskResult } from './cmd-j/task-search.test-fixture'
import { useWorktreeJumpPalettePluginSelection } from './use-worktree-jump-palette-plugin-selection'
import { useWorktreeJumpPaletteTaskSelection } from './use-worktree-jump-palette-task-selection'

vi.mock('@/lib/open-plugin-search-result', () => ({ openPluginSearchResult: vi.fn() }))

const palette = {
  workspaces: [],
  recordFeatureInteraction: vi.fn(),
  skipRestoreFocusRef: { current: false },
  setSelectedItemId: vi.fn()
}
const boardOpen = () => useAppStore.getState().agentDashboardDrawerOpen

beforeEach(() => useAppStore.setState({ agentDashboardDrawerOpen: true, openTaskPage: vi.fn() }))
afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it('brings a task in front of the agents board', () => {
  const { result } = renderHook(() =>
    useWorktreeJumpPaletteTaskSelection({
      ...palette,
      visible: true,
      taskItems: [{ id: jiraTaskResult.id, type: 'task', result: jiraTaskResult }],
      handleSelectWorktree: vi.fn()
    })
  )
  result.current(jiraTaskResult)
  expect(useAppStore.getState().openTaskPage).toHaveBeenCalled()
  expect(boardOpen()).toBe(false)
})

it('closes the agents board only for a plugin result that opened', () => {
  const [source] = readPluginSearchSources([linksPlugin])
  const found: PluginSearchResult = {
    source,
    hostId: 'local',
    hostLabel: 'Local',
    item: linkFound('Guide')
  }
  const { result } = renderHook(() =>
    useWorktreeJumpPalettePluginSelection({ ...palette, closeModal: vi.fn() })
  )
  vi.mocked(openPluginSearchResult).mockReturnValue('unavailable')
  result.current(found)
  expect(boardOpen()).toBe(true)
  vi.mocked(openPluginSearchResult).mockReturnValue('opened')
  result.current(found)
  expect(boardOpen()).toBe(false)
})
