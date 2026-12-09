import type * as fsModule from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { existingPaths } = vi.hoisted(() => ({ existingPaths: new Set<string>() }))

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof fsModule>('node:fs')
  return { ...actual, existsSync: (p: string) => existingPaths.has(p) }
})

import { detectInstalledBrowsers } from './browser-cookie-detection'

const originalPlatform = process.platform
const originalHome = process.env.HOME

beforeEach(() => {
  existingPaths.clear()
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  process.env.HOME = '/Users/test'
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  process.env.HOME = originalHome
})

describe('Vivaldi cookie import source', () => {
  it('detects the macOS profile store', async () => {
    const cookiesPath = '/Users/test/Library/Application Support/Vivaldi/Default/Cookies'
    existingPaths.add(cookiesPath)

    const vivaldi = (await detectInstalledBrowsers()).find(
      (browser) => browser.family === 'vivaldi'
    )

    expect(vivaldi?.label).toBe('Vivaldi')
    expect(vivaldi?.cookiesPath).toBe(cookiesPath)
  })
})
