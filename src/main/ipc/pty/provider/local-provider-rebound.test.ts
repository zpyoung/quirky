import { describe, expect, it, vi } from 'vitest'

import { rebindLocalProviderListeners } from './listener-lifecycle'
import { onLocalPtyProviderRebound } from './local-provider-rebound'

describe('a replaced terminal provider (a terminal service restart)', () => {
  it('tells main to show the live terminals it reports', () => {
    const listener = vi.fn()
    const stop = onLocalPtyProviderRebound(listener)
    rebindLocalProviderListeners()
    stop()
    rebindLocalProviderListeners()
    expect(listener).toHaveBeenCalledOnce()
  })

  it('one failing listener does not stop the others', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const later = vi.fn()
    const stops = [
      onLocalPtyProviderRebound(() => {
        throw new Error('boom')
      }),
      onLocalPtyProviderRebound(later)
    ]
    rebindLocalProviderListeners()
    stops.forEach((stop) => stop())
    expect(later).toHaveBeenCalledOnce()
  })
})
