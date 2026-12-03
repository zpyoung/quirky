import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkstreamHome } from '../../../../shared/fork-workstreams/workstream-types'

const mocks = vi.hoisted(() => ({
  state: { openWorkstreamDashboard: vi.fn() },
  hasDashboard: vi.fn(),
  activateAndRevealWorkspace: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.state }
}))

vi.mock('@/fork-workstreams/workstream-selectors', () => ({
  selectWorkstreamHasDashboard: mocks.hasDashboard
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))

import { openWorkstreamHome } from './workstream-home-navigation'

const HOME: WorkstreamHome = {
  hostId: 'local',
  workspaceKey: 'folder:home-1',
  folderPath: '/ws/home-1'
}
const WORKSTREAM = { id: 'ws-1', home: HOME }

describe('openWorkstreamHome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
  })

  it('opens the dashboard when the workstream has one', () => {
    mocks.hasDashboard.mockReturnValue(true)

    expect(openWorkstreamHome(WORKSTREAM)).toBe(true)

    expect(mocks.state.openWorkstreamDashboard).toHaveBeenCalledWith('ws-1')
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('focuses the home workspace when the liaison is off or the host cannot serve it', () => {
    mocks.hasDashboard.mockReturnValue(false)

    expect(openWorkstreamHome(WORKSTREAM)).toBe(true)

    expect(mocks.state.openWorkstreamDashboard).not.toHaveBeenCalled()
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith(
      'folder:home-1',
      expect.anything()
    )
  })

  it('hands back to a caller-supplied fallback instead of the home workspace', () => {
    mocks.hasDashboard.mockReturnValue(false)
    const fallback = vi.fn(() => false)

    expect(openWorkstreamHome(WORKSTREAM, fallback)).toBe(false)

    expect(fallback).toHaveBeenCalled()
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
  })
})
