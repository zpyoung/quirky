import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ isWebClient: false }))

vi.mock('@/lib/web-client-location', () => ({ isWebClientLocation: () => mocks.isWebClient }))
vi.mock('./local-structured-session-tabs-sync/inventory-refresh', () => ({
  restoreLocalStructuredSessionTabsOnce: vi.fn(async () => undefined)
}))

import {
  localStructuredChatsInUse,
  resetLocalStructuredChatsForTests,
  restoreLocalStructuredChatsAtStartup
} from './local-structured-chats'

beforeEach(() => {
  mocks.isWebClient = false
  resetLocalStructuredChatsForTests()
})

describe("startup's restore of this machine's structured chats", () => {
  // Chat is always a launchable row, so its chats come back whether or not a launch ever made one.
  it('restores the chats of a machine that holds none', async () => {
    const step = vi.fn(async () => undefined)

    await restoreLocalStructuredChatsAtStartup(step)

    expect(step).toHaveBeenCalledOnce()
  })

  it('never restores in the browser client', async () => {
    mocks.isWebClient = true
    const step = vi.fn(async () => undefined)

    await restoreLocalStructuredChatsAtStartup(step)

    expect(step).not.toHaveBeenCalled()
  })
})

describe('whether this machine mirrors structured chats', () => {
  it('is on for the desktop app and off for the browser client', async () => {
    await expect(localStructuredChatsInUse()).resolves.toBe(true)

    mocks.isWebClient = true
    await expect(localStructuredChatsInUse()).resolves.toBe(false)
  })
})
