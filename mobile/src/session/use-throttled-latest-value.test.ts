import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { useThrottledLatestValue } from './use-throttled-latest-value'

const mount = () =>
  mountHook<string | undefined, string | undefined>(
    (value) => useThrottledLatestValue(value, 50),
    'a'
  )

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

describe('useThrottledLatestValue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('emits the first frame immediately', () => {
    expect(mount().current).toBe('a')
  })

  it('holds rapid updates but eventually emits the latest value', () => {
    const hook = mount()
    hook.rerender('ab')
    hook.rerender('abc')
    expect(hook.current).toBe('a')
    advance(50)
    expect(hook.current).toBe('abc')
  })

  it('clears immediately and drops the trailing emit when the value goes undefined', () => {
    const hook = mount()
    hook.rerender('ab')
    expect(hook.current).toBe('a')
    hook.rerender(undefined)
    expect(hook.current).toBeUndefined()
    advance(50)
    expect(hook.current).toBeUndefined()
  })
})
