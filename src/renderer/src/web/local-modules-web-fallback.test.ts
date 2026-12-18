import { describe, expect, it, vi } from 'vitest'
import type { PreloadApi } from '../../../preload/api-types'
import { withFallback } from './preload-api/web-fallback-api'

type WebPreloadShape = {
  localModules?: PreloadApi['localModules']
  pet?: PreloadApi['pet']
}

function createWebApi(): WebPreloadShape {
  const target: WebPreloadShape = {}
  return withFallback(target, [])
}

describe('web fallback localModules', () => {
  it('reads missing desktop-only localModules as undefined with no own key', () => {
    const api = createWebApi()
    expect(api.localModules).toBeUndefined()
    expect(Object.hasOwn(api, 'localModules')).toBe(false)
  })

  it('still produces the normal fallback for an ordinary unsupported namespace', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const api = createWebApi()
      expect(api.pet).toBeDefined()
      if (!api.pet) {
        throw new Error('expected fallback pet namespace')
      }
      await expect(api.pet.import()).resolves.toBeUndefined()
    } finally {
      vi.restoreAllMocks()
    }
  })
})
