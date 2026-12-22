import { describe, expect, it, vi } from 'vitest'
import type { AppUpdateState } from './app-update-checker'
import { useWallAppUpdate } from './use-wall-app-update'
import { useWallAppUpdate as usePageWallAppUpdate } from './use-wall-app-update.web'

const runtime = vi.hoisted(() => {
  const state: { snapshot: AppUpdateState } = {
    snapshot: { lastCheckedAt: null, available: null, dismissedVersion: null, checking: false }
  }
  return state
})

vi.mock('./app-update-runtime', () => ({ useAppUpdateState: () => runtime.snapshot }))

const RELEASE = { version: '0.0.52', url: 'https://example.test/0.0.52' }

describe('useWallAppUpdate', () => {
  it.each([
    ['a release dismissed on home, the way past the wall', RELEASE, RELEASE.version, RELEASE],
    ['nothing when no release is known', null, null, null]
  ])('offers %s', (_name, available, dismissedVersion, offered) => {
    runtime.snapshot = { lastCheckedAt: 1, available, dismissedVersion, checking: false }
    expect(useWallAppUpdate()).toEqual(offered)
  })
})

describe('the page form of useWallAppUpdate', () => {
  it('offers nothing', () => {
    expect(usePageWallAppUpdate()).toBeNull()
  })
})
