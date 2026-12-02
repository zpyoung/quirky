// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  start: vi.fn(async (_sync: { isDisposed: () => boolean }) => undefined),
  isWebClient: false
}))

vi.mock('./local-structured-session-tabs-sync/subscription', () => ({
  startLocalStructuredSessionTabsSync: mocks.start
}))
vi.mock('@/lib/web-client-location', () => ({ isWebClientLocation: () => mocks.isWebClient }))

import { useAppStore } from '../store'
import { useLocalStructuredSessionTabsSync } from './local-structured-session-tabs-sync'

async function mountSync(): Promise<void> {
  renderHook(() => useLocalStructuredSessionTabsSync())
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  mocks.start.mockClear()
  mocks.isWebClient = false
  useAppStore.setState({ workspaceSessionReady: true, terminalStartupRestorationReady: true })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe("this machine's structured chat mirror", () => {
  // Chat is always launchable, so the mirror runs whether or not this machine holds a chat yet.
  it('mirrors this machine once the workspace session is ready', async () => {
    await mountSync()

    expect(mocks.start).toHaveBeenCalledOnce()
  })

  it('waits for the workspace session before mirroring', async () => {
    useAppStore.setState({ workspaceSessionReady: false })

    await mountSync()

    expect(mocks.start).not.toHaveBeenCalled()
  })

  it('never runs in the browser client, which has no runtime of its own', async () => {
    mocks.isWebClient = true

    await mountSync()

    expect(mocks.start).not.toHaveBeenCalled()
  })
})
