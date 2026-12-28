// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store'
import { useDesktopDockRoutes } from './desktop-dock-navigation'

type RouteState = Pick<
  AppState,
  | 'persistedUIReady'
  | 'sidebarOpen'
  | 'activeWorktreeId'
  | 'rightSidebarTab'
  | 'rightSidebarOpen'
  | 'rightSidebarRouteRequestId'
>
const mocks = vi.hoisted(() => ({
  listeners: new Set<(next: RouteState, previous: RouteState) => void>(),
  state: {
    persistedUIReady: true,
    sidebarOpen: true,
    activeWorktreeId: null,
    rightSidebarTab: 'avatar',
    rightSidebarOpen: false,
    rightSidebarRouteRequestId: 0
  } satisfies RouteState,
  openAvatar: vi.fn(),
  dockDispatch: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    setState: vi.fn(),
    subscribe: (listener: (next: RouteState, previous: RouteState) => void) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('@/components/avatar/open-avatar-tab', () => ({ openAvatarTab: mocks.openAvatar }))
vi.mock('./dock-layout-store', () => ({ dockLayoutStore: { dispatch: mocks.dockDispatch } }))

beforeEach(() => {
  mocks.openAvatar.mockClear()
  mocks.dockDispatch.mockClear()
})
afterEach(cleanup)

async function request(open: boolean): Promise<void> {
  const previous: RouteState = mocks.state
  const next: RouteState = {
    ...previous,
    rightSidebarOpen: open,
    rightSidebarRouteRequestId: previous.rightSidebarRouteRequestId + 1
  }
  await act(async () => {
    for (const listener of mocks.listeners) {
      listener(next, previous)
    }
    await Promise.resolve()
  })
}

describe('retired desktop Avatar sidebar requests', () => {
  it('routes explicit open intent to the workspace without opening an unrelated dock or page', async () => {
    renderHook(useDesktopDockRoutes)
    await request(true)
    expect(mocks.openAvatar).toHaveBeenCalledTimes(1)
    expect(mocks.dockDispatch).not.toHaveBeenCalled()
  })

  it('does not turn an obsolete sidebar close into a workspace toggle', async () => {
    renderHook(useDesktopDockRoutes)
    await request(false)
    expect(mocks.openAvatar).not.toHaveBeenCalled()
    expect(mocks.dockDispatch).not.toHaveBeenCalled()
  })
})
