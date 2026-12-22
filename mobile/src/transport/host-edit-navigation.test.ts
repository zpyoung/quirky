import { describe, expect, it, vi } from 'vitest'
import {
  hostStackHostRoute,
  navigateToHostStackRoute,
  type HostStackNavigationState
} from '../navigation/host-stack-navigation'
import { mobileHostEditRouteTarget } from './host-edit-navigation'

function navigationHarness(initialState: HostStackNavigationState) {
  let stateListener = () => {}
  let state = initialState
  const unsubscribeState = vi.fn()
  const navigation = {
    addListener: vi.fn((_event: 'state', listener: () => void) => {
      stateListener = listener
      return unsubscribeState
    }),
    dispatch: vi.fn(),
    getState: () => state
  }
  return {
    navigation,
    setState(nextState: HostStackNavigationState) {
      state = nextState
      stateListener()
    },
    unsubscribeState
  }
}

// Edit now waits for the nested host stack, not just the root `h` route, so every committed
// state below carries the stack the replacement targets.
function committedHostState(hostIdParam: string): HostStackNavigationState {
  return {
    index: 1,
    routes: [
      { name: 'index' },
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

/** Starts an Edit navigation from the root list and returns the harness driving it. */
function editFromList(hostId: string) {
  const harness = navigationHarness({ index: 0, routes: [{ name: 'index' }] })
  const push = vi.fn()
  const controller = navigateToHostStackRoute(
    harness.navigation,
    { push, replace: vi.fn() },
    hostId,
    mobileHostEditRouteTarget(hostId)
  )
  return { ...harness, push, controller }
}

describe('mobile host edit navigation', () => {
  it('waits for the expected host stack to commit before replacing it with Edit', () => {
    const harness = editFromList('host/1')

    expect(harness.push).toHaveBeenCalledWith(hostStackHostRoute('host/1'))
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()

    // The host route commits before its stack mounts; the old root-only predicate fired here.
    harness.setState({ index: 1, routes: [{ name: 'index' }, { name: 'h' }] })
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()

    harness.setState(committedHostState('host%2F1'))

    expect(harness.unsubscribeState).toHaveBeenCalledOnce()
    expect(harness.navigation.dispatch).toHaveBeenCalledWith({
      type: 'REPLACE',
      target: '/h',
      source: 'host-index',
      payload: mobileHostEditRouteTarget('host/1')
    })
  })

  it('does not replace an unrelated host route', () => {
    const harness = editFromList('host-1')
    harness.setState(committedHostState('host-2'))

    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
  })

  it('disposes itself when navigation leaves the host flow without cancel()', () => {
    const harness = editFromList('host-1')

    // Enter the host flow for a different host, then leave it entirely.
    harness.setState(committedHostState('host-2'))
    harness.setState({ index: 0, routes: [{ name: 'index' }] })
    expect(harness.unsubscribeState).toHaveBeenCalledOnce()

    // A late matching commit must not resurrect the replacement.
    harness.setState(committedHostState('host-1'))
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
  })

  it('cancels a pending replacement when navigation leaves the host flow', () => {
    const harness = editFromList('host-1')

    harness.setState(committedHostState('host-2'))
    harness.controller.cancel()
    harness.setState(committedHostState('host-1'))

    expect(harness.unsubscribeState).toHaveBeenCalledOnce()
    expect(harness.navigation.dispatch).not.toHaveBeenCalled()
  })

  it('unsubscribes when mounting the host throws synchronously', () => {
    const harness = navigationHarness({ index: 0, routes: [{ name: 'index' }] })
    const error = new Error('navigation failed')

    expect(() =>
      navigateToHostStackRoute(
        harness.navigation,
        {
          push: () => {
            throw error
          },
          replace: vi.fn()
        },
        'host-1',
        mobileHostEditRouteTarget('host-1')
      )
    ).toThrow(error)
    expect(harness.unsubscribeState).toHaveBeenCalledOnce()
  })
})
