import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkstreamHome } from '../../../../shared/fork-workstreams/workstream-types'

const mocks = vi.hoisted(() => ({
  state: { openWorkstreamDashboard: vi.fn() },
  hasDashboard: vi.fn(),
  ownerEnvironmentById: Object.fromEntries<string>([]),
  activateAndRevealWorkspace: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.state }
}))

vi.mock('@/fork-workstreams/workstream-selectors', () => ({
  selectWorkstreamHasDashboard: mocks.hasDashboard,
  selectWorkstreamHomeHostId: (
    _state: unknown,
    workstream: { id: string; home: { hostId: string } }
  ) =>
    mocks.ownerEnvironmentById[workstream.id]
      ? `runtime:${mocks.ownerEnvironmentById[workstream.id]}`
      : workstream.home.hostId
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
    mocks.ownerEnvironmentById = {}
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
  })

  it('opens the dashboard on its default tab when the workstream has one', () => {
    mocks.hasDashboard.mockReturnValue(true)

    expect(openWorkstreamHome(WORKSTREAM)).toBe(true)

    expect(mocks.state.openWorkstreamDashboard).toHaveBeenCalledTimes(1)
    expect(mocks.state.openWorkstreamDashboard).toHaveBeenCalledWith('ws-1')
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('prefers the dashboard over a caller-supplied fallback', () => {
    mocks.hasDashboard.mockReturnValue(true)
    const fallback = vi.fn(() => true)

    expect(openWorkstreamHome(WORKSTREAM, fallback)).toBe(true)

    expect(mocks.state.openWorkstreamDashboard).toHaveBeenCalledWith('ws-1')
    expect(fallback).not.toHaveBeenCalled()
  })

  it('focuses the home workspace when the host cannot serve a dashboard', () => {
    mocks.hasDashboard.mockReturnValue(false)

    expect(openWorkstreamHome(WORKSTREAM)).toBe(true)

    expect(mocks.state.openWorkstreamDashboard).not.toHaveBeenCalled()
    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith(
      'folder:home-1',
      expect.anything()
    )
  })

  it('focuses a paired workstream’s home on the environment that owns it', () => {
    mocks.hasDashboard.mockReturnValue(false)
    mocks.ownerEnvironmentById = { 'ws-1': 'env-1' }

    expect(openWorkstreamHome(WORKSTREAM)).toBe(true)

    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('folder:home-1', {
      executionHostId: 'runtime:env-1'
    })
  })

  it('hands back to a caller-supplied fallback instead of the home workspace', () => {
    mocks.hasDashboard.mockReturnValue(false)
    const fallback = vi.fn(() => false)

    expect(openWorkstreamHome(WORKSTREAM, fallback)).toBe(false)

    expect(fallback).toHaveBeenCalled()
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
  })
})
