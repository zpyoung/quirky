import { describe, expect, it, vi } from 'vitest'
import { getNotificationNavigationTarget } from './notification-routing'
import {
  hostStackHostRoute,
  navigateToHostStackRoute,
  type HostStackNavigationState
} from '../navigation/host-stack-navigation'

function navigationHarness(initialState: HostStackNavigationState | undefined) {
  const stateListeners = new Set<() => void>()
  let state = initialState
  const navigation = {
    addListener: vi.fn((_event: 'state', listener: () => void) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    }),
    dispatch: vi.fn(),
    getState: () => state
  }
  return {
    navigation,
    setState(nextState: HostStackNavigationState | undefined) {
      state = nextState
      for (const listener of stateListeners) {
        listener()
      }
    }
  }
}

// A notification tap is handled by app/_layout.tsx, which Expo Router mounts as a screen of its
// own internal navigator — hence the extra `__root` level around the app's root stack.
function rootLayoutScopedState(inner: HostStackNavigationState): HostStackNavigationState {
  return { key: 'internal', index: 0, routes: [{ key: '__root', name: '__root', state: inner }] }
}

const INDEX = { name: 'index' }
type Target = NonNullable<ReturnType<typeof getNotificationNavigationTarget>>

/** A host stack already showing one workspace of the target's host. */
function onWorkspace(target: Target, key: string, worktreeId: string) {
  const params = { hostId: 'host', worktreeId }
  return {
    name: 'h',
    state: {
      key: 'host-stack',
      index: 0,
      routes: [{ key, name: target.sessionTarget!.name, params }]
    }
  }
}

describe('notification route coordination', () => {
  it('mounts the host before replacing it with the notification session, from a cold navigator', () => {
    const target = getNotificationNavigationTarget({
      hostId: 'host/one',
      worktreeId: 'repo::/Users/me/quirky/workspaces/feature'
    })
    // Cold start: the tap is handled before the root navigator has committed any state.
    const harness = navigationHarness(undefined)
    const push = vi.fn()

    navigateToHostStackRoute(
      harness.navigation,
      { push, replace: vi.fn() },
      target!.hostId,
      target!.sessionTarget!
    )

    expect(push).toHaveBeenCalledWith(hostStackHostRoute('host/one'))
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()

    harness.setState(rootLayoutScopedState({ index: 0, routes: [INDEX] }))
    harness.setState(
      rootLayoutScopedState({ index: 1, routes: [INDEX, { name: 'h', state: undefined }] })
    )
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()

    const params = { hostId: encodeURIComponent('host/one') }
    const hostStack = {
      key: '/h',
      index: 0,
      routes: [{ key: 'host-index', name: '[hostId]/index', params }]
    }
    harness.setState(
      rootLayoutScopedState({ index: 1, routes: [INDEX, { name: 'h', state: hostStack }] })
    )

    expect(harness.navigation.dispatch).toHaveBeenCalledWith({
      type: 'REPLACE',
      target: '/h',
      source: 'host-index',
      payload: target!.sessionTarget
    })
  })

  it('leaves a host-only notification as a shallow push with nothing to coordinate', () => {
    expect(getNotificationNavigationTarget({ hostId: 'host-1' })?.sessionTarget).toBeNull()
  })
})

it('reuses the current workspace screen and targets the notification pane without pushing', () => {
  const target = getNotificationNavigationTarget({
    hostId: 'host',
    worktreeId: 'folder::/workspace',
    paneKey: 'agent-tab:leaf'
  })!
  const workspace = onWorkspace(target, 'existing-workspace', 'folder::/workspace')
  const harness = navigationHarness(rootLayoutScopedState({ index: 1, routes: [INDEX, workspace] }))
  const router = { push: vi.fn(), replace: vi.fn() }
  const controller = navigateToHostStackRoute(
    harness.navigation,
    router,
    target.hostId,
    target.sessionTarget!
  )
  expect(router.push).not.toHaveBeenCalled()
  expect(router.replace).not.toHaveBeenCalled()
  expect(harness.navigation.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: 'SET_PARAMS',
    target: 'host-stack',
    source: 'existing-workspace',
    payload: { params: target.sessionTarget!.params }
  })
  expect(controller.isActive()).toBe(false)
})

it('does not reuse a different workspace on the same host', () => {
  const target = getNotificationNavigationTarget({ hostId: 'host', worktreeId: 'workspace-b' })!
  const workspace = onWorkspace(target, 'workspace-a', 'workspace-a')
  const harness = navigationHarness(rootLayoutScopedState({ index: 0, routes: [workspace] }))
  const router = { push: vi.fn(), replace: vi.fn() }
  navigateToHostStackRoute(harness.navigation, router, target.hostId, target.sessionTarget!)
  expect(router.push).toHaveBeenCalledOnce()
  expect(harness.navigation.dispatch).not.toHaveBeenCalled()
})
