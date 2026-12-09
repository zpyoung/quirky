import { describe, expect, it, vi } from 'vitest'
import { BrowserHostRequestRegistry } from './browser-host-request-registry'

function desktop(registry: BrowserHostRequestRegistry, pairedDeviceId: string) {
  const { promise: requestId, resolve } = Promise.withResolvers<string>()
  const emit = vi.fn(({ requestId }: { requestId: string }) => resolve(requestId))
  registry.register({ pairedDeviceId, emit })
  return { requestId, emit }
}

describe('browser host requests', () => {
  it('shares concurrent opens without accepting a different device’s lease', async () => {
    const registry = new BrowserHostRequestRegistry()
    const older = desktop(registry, 'older')
    const newer = desktop(registry, 'newer')
    const first = registry.request()
    const second = registry.request()
    const params = { requestId: await newer.requestId, browserHostClientId: 'lease-b' }

    expect(registry.settle({ pairedDeviceId: 'older' }, params)).toBe(false)
    expect(registry.settle({ pairedDeviceId: 'newer' }, params)).toBe(true)
    await expect(Promise.all([first, second])).resolves.toEqual([
      { pairedDeviceId: 'newer', browserHostClientId: 'lease-b' },
      { pairedDeviceId: 'newer', browserHostClientId: 'lease-b' }
    ])
    expect(older.emit).not.toHaveBeenCalled()
  })

  it('tries another desktop only after a decline', async () => {
    const registry = new BrowserHostRequestRegistry()
    const older = desktop(registry, 'older')
    const newer = desktop(registry, 'newer')
    const hosted = registry.request()

    registry.settle({ pairedDeviceId: 'newer' }, { requestId: await newer.requestId })
    registry.settle(
      { pairedDeviceId: 'older' },
      {
        requestId: await older.requestId,
        browserHostClientId: 'lease-a'
      }
    )
    await expect(hosted).resolves.toEqual({
      pairedDeviceId: 'older',
      browserHostClientId: 'lease-a'
    })
  })

  it('does not take a second lease if the requested desktop may still answer', async () => {
    vi.useFakeTimers()
    try {
      const registry = new BrowserHostRequestRegistry({ desktopTimeoutMs: 1000 })
      const older = desktop(registry, 'older')
      desktop(registry, 'newer')
      const closed = expect(registry.request()).rejects.toThrow('browser_host_unavailable')
      await vi.advanceTimersByTimeAsync(1000)
      await closed
      expect(older.emit).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
