import { describe, expect, it, vi } from 'vitest'
import {
  coordinateHostStackNavigation,
  hostStackHostRoute,
  hostStackRouteHref,
  navigateToHostStackRoute,
  type HostStackNavigationState
} from './host-stack-navigation'

const TARGET = { name: '[hostId]/tasks', params: { hostId: 'host/one' } } as const
const OTHER_TARGET = {
  name: '[hostId]/session/[worktreeId]',
  params: { hostId: 'host/one', worktreeId: 'repo::/tmp/wt' }
} as const

// Removal is modeled for real: a no-op unsubscribe would let `setState` keep
// calling a canceled listener, testing the `active` guard instead of teardown.
function navigationHarness(initialState: HostStackNavigationState | undefined) {
  const stateListeners = new Set<() => void>()
  let state = initialState
  const unsubscribe = vi.fn()
  const navigation = {
    addListener: vi.fn((_event: 'state', listener: () => void) => {
      stateListeners.add(listener)
      return () => {
        unsubscribe()
        stateListeners.delete(listener)
      }
    }),
    dispatch: vi.fn(),
    getState: () => state
  }
  return {
    navigation,
    unsubscribe,
    listenerCount: () => stateListeners.size,
    setState(nextState: HostStackNavigationState | undefined) {
      state = nextState
      for (const listener of stateListeners) {
        listener()
      }
    }
  }
}

function committedHostState(hostIdParam: string): HostStackNavigationState {
  return {
    index: 0,
    routes: [
      {
        name: 'h',
        state: {
          key: '/h',
          index: 0,
          routes: [{ key: 'host-index', name: '[hostId]/index', params: { hostId: hostIdParam } }]
        }
      }
    ]
  }
}

// The shape app/_layout.tsx sees: Expo Router mounts it as a screen of its own internal
// navigator, so every route the host stack lives in sits one level below.
function rootLayoutScopedState(inner: HostStackNavigationState): HostStackNavigationState {
  return { key: 'internal', index: 0, routes: [{ key: '__root', name: '__root', state: inner }] }
}

const REPLACE_TO_TARGET = { type: 'REPLACE', target: '/h', source: 'host-index', payload: TARGET }

/** Starts a transition to `TARGET` for host/one from a stack that has not mounted the host. */
function startTransition(
  initialState: HostStackNavigationState | undefined = {
    index: 0,
    routes: [{ name: 'index' }]
  }
) {
  const harness = navigationHarness(initialState)
  const router = { push: vi.fn(), replace: vi.fn() }
  const controller = navigateToHostStackRoute(harness.navigation, router, 'host/one', TARGET)
  return { ...harness, ...router, controller }
}

describe('host stack navigation', () => {
  it('matches a host committed as the encoded segment it was pushed as', () => {
    const harness = startTransition()
    expect(harness.push).toHaveBeenCalledWith(hostStackHostRoute('host/one'))
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()

    harness.setState(committedHostState(encodeURIComponent('host/one')))

    expect(harness.navigation.dispatch).toHaveBeenCalledTimes(1)
    expect(harness.navigation.dispatch).toHaveBeenCalledWith(REPLACE_TO_TARGET)
  })

  it('replaces the host stack seen from the root layout, one navigator further down', () => {
    const harness = startTransition(
      rootLayoutScopedState({ index: 0, routes: [{ name: 'index' }] })
    )

    harness.setState(rootLayoutScopedState(committedHostState('host/one')))

    expect(harness.navigation.dispatch).toHaveBeenCalledWith(REPLACE_TO_TARGET)
  })

  it('survives the state emitted before the root navigator has hydrated', () => {
    // not `startTransition`: an `undefined` argument would take its default stack
    const harness = navigationHarness(undefined)
    navigateToHostStackRoute(
      harness.navigation,
      { push: vi.fn(), replace: vi.fn() },
      'host/one',
      TARGET
    )

    expect(() => harness.setState(undefined)).not.toThrow()
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()

    harness.setState(rootLayoutScopedState(committedHostState('host/one')))
    expect(harness.navigation.dispatch).toHaveBeenCalledTimes(1)
  })

  it('replaces through Expo Router when root state omits the mounted child stack', () => {
    const harness = startTransition()
    harness.setState({ index: 0, routes: [{ name: 'h', params: { hostId: 'host/one' } }] })

    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
    expect(harness.replace).toHaveBeenCalledWith(hostStackRouteHref(TARGET))
    expect(harness.listenerCount()).toBe(0)
  })

  it('abandons the transition when navigation leaves the host route it was waiting on', () => {
    const harness = startTransition()
    harness.setState({ index: 0, routes: [{ name: 'h' }] })
    harness.setState({ index: 0, routes: [{ name: 'index' }] })
    harness.setState(committedHostState('host/one'))

    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
    expect(harness.listenerCount()).toBe(0)
  })

  it('ignores a different host whose id merely decodes badly', () => {
    const harness = startTransition()
    harness.setState(committedHostState('100%'))

    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
  })

  it('stops listening and never replaces once canceled', () => {
    const harness = startTransition()
    expect(harness.listenerCount()).toBe(1)
    harness.controller.cancel()

    expect(harness.unsubscribe).toHaveBeenCalledTimes(1)
    expect(harness.listenerCount()).toBe(0)
    expect(harness.controller.isActive()).toBe(false)

    harness.setState(committedHostState('host/one'))
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
  })

  it('retargets a still-pending transition to the same host instead of pushing twice', () => {
    const harness = navigationHarness({ index: 0, routes: [{ name: 'index' }] })
    const push = vi.fn()
    const router = { push, replace: vi.fn() }

    const pending = coordinateHostStackNavigation(
      null,
      harness.navigation,
      router,
      'host/one',
      TARGET
    )
    const retargeted = coordinateHostStackNavigation(
      pending,
      harness.navigation,
      router,
      'host/one',
      OTHER_TARGET
    )

    expect(retargeted).toBe(pending)
    expect(push).toHaveBeenCalledTimes(1)
    expect(harness.listenerCount()).toBe(1)

    harness.setState(committedHostState('host/one'))

    expect(harness.navigation.dispatch).toHaveBeenCalledTimes(1)
    expect(harness.navigation.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ payload: OTHER_TARGET })
    )
  })
})
