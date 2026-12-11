import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { ConnectionState } from './types'
import { useCalmMobileConnection } from './use-calm-mobile-connection'

it('shows first connect and pairing failure immediately, but damps recovery of a known host', () => {
  vi.useFakeTimers()
  let tree: ReactTestRenderer | undefined
  let displayed: ConnectionState | undefined
  function Probe(props: { state: ConnectionState; lastConnectedAt: number | null }) {
    displayed = useCalmMobileConnection('desk', props.state, props.lastConnectedAt)
    return null
  }
  const setState = (state: ConnectionState, lastConnectedAt: number | null) => {
    const node = createElement(Probe, { state, lastConnectedAt })
    act(() => {
      if (tree) {
        tree.update(node)
      } else {
        tree = create(node)
      }
    })
  }
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  try {
    setState('connecting', null)
    expect(displayed).toBe('connecting')
    setState('connected', Date.now())
    const online = Date.now()
    setState('reconnecting', online)
    advance(4_999)
    expect(displayed).toBe('connected')
    advance(1)
    expect(displayed).toBe('reconnecting')
    setState('connected', Date.now())
    expect(displayed).toBe('reconnecting')
    advance(2_000)
    expect(displayed).toBe('connected')
    setState('auth-failed', online)
    expect(displayed).toBe('auth-failed')
  } finally {
    act(() => tree?.unmount())
    vi.useRealTimers()
  }
})
