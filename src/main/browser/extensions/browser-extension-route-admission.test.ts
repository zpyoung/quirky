import { expect, it, vi } from 'vitest'
import {
  bindBrowserExtensionRoutePartition,
  browserExtensionRouteBinding,
  unbindBrowserExtensionRoutePartition
} from './browser-extension-route-admission'

it('revokes a changed profile immediately and does not tear down the active owner on an authority refresh', () => {
  const partition = `persist:quirky-browser-v1-${'a'.repeat(64)}`
  const stale = vi.fn()
  const current = vi.fn()
  try {
    bindBrowserExtensionRoutePartition(partition, 'stale-profile', () => true)
    const original = browserExtensionRouteBinding(partition)
    if (!original) {
      throw new Error('Route was not admitted')
    }
    original.release = stale
    bindBrowserExtensionRoutePartition(partition, 'current-profile', () => true)
    expect(stale).toHaveBeenCalledTimes(1)
    const replacement = browserExtensionRouteBinding(partition)
    if (!replacement) {
      throw new Error('Replacement route was not admitted')
    }
    replacement.release = current
    bindBrowserExtensionRoutePartition(partition, 'current-profile', () => true)
    expect(current).not.toHaveBeenCalled()
    expect(browserExtensionRouteBinding(partition)).not.toBe(replacement)
    unbindBrowserExtensionRoutePartition(partition)
    expect(current).toHaveBeenCalledTimes(1)
    expect(browserExtensionRouteBinding(partition)).toBeUndefined()
  } finally {
    unbindBrowserExtensionRoutePartition(partition)
  }
})
