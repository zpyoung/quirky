import { describe, expect, it, vi } from 'vitest'
import { formatEndpoint, testHostReachability, unreachableHostDetail } from './host-reachability'

describe('unreachableHostDetail', () => {
  it.each([
    [
      'points at Tailscale for tailnet CGNAT endpoints',
      'ws://100.65.9.106:6768',
      'Cannot reach 100.65.9.106:6768 — check Tailscale'
    ],
    [
      'points at Tailscale for MagicDNS endpoints',
      'ws://my-desktop.tailnet-1234.ts.net:6768',
      'Cannot reach my-desktop.tailnet-1234.ts.net:6768 — check Tailscale'
    ],
    ['stays generic for LAN endpoints', 'ws://192.168.1.50:6768', 'Cannot reach 192.168.1.50:6768'],
    [
      'does not treat non-CGNAT 100.x addresses as Tailscale',
      'ws://100.20.1.5:6768',
      'Cannot reach 100.20.1.5:6768'
    ]
  ])('%s', (_name, endpoint, detail) => {
    expect(unreachableHostDetail(endpoint)).toBe(detail)
  })

  it('does not echo malformed endpoints that may contain credentials', () => {
    expect(formatEndpoint('not-a-url?token=secret')).toBe('invalid endpoint')
  })
})

describe('testHostReachability', () => {
  it('returns false without leaving timers when WebSocket rejects a malformed endpoint', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor() {
          throw new TypeError('Invalid URL')
        }
      }
    )

    try {
      await expect(testHostReachability('not-a-url')).resolves.toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
