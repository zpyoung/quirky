// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { MercuryProfileStatus } from '../../../../shared/mercury-profiles'
import { AvatarDownBanner } from './AvatarDownBanner'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))

vi.mock('../needs-you/NeedsYouList', () => ({ NeedsYouList: () => null }))
vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.call }))
vi.mock('@/runtime/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => ['mercury-profiles.v1'],
  readLocalRuntimeCapabilitiesOrUnknown: () => ['mercury-profiles.v1'],
  subscribeLocalRuntimeCapabilitiesKnown: () => () => {}
}))

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const originalState = useAppStore.getState()

function hostProfile(profile: Pick<MercuryProfileStatus, 'engine' | 'readiness'>): void {
  mocks.call.mockImplementation(async (_target: unknown, method: string) =>
    method === 'mercuryProfiles.list' ? { profiles: [{ role: 'avatar', ...profile }] } : undefined
  )
}

async function withBanner(check: (container: HTMLElement) => Promise<void> | void): Promise<void> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<AvatarDownBanner reason="no-eligible-engine" />))
    await check(container)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
}

beforeEach(() => {
  hostProfile({ engine: 'claude', readiness: { state: 'ready' } })
})

afterEach(() => {
  useAppStore.setState(originalState, true)
  mocks.call.mockReset()
})

it("gives Mercury's own reason when it blocks the avatar", async () => {
  hostProfile({
    engine: 'mercury',
    readiness: { state: 'blocked', reason: 'connection-required' }
  })
  await withBanner((container) => {
    expect(container.textContent).toContain(
      "Mercury can't run the avatar. Reconnect the selected provider in Avatar settings."
    )
    expect(container.textContent).not.toContain('Claude')
    expect(container.querySelector('button')?.textContent).toBe('Open settings')
  })
})

it('asks for a reconnect, not a message retry, when the provider rejects the connection', async () => {
  hostProfile({
    engine: 'mercury',
    readiness: { state: 'blocked', reason: 'credential-rejected' }
  })
  await withBanner((container) => {
    expect(container.textContent).toContain(
      "Mercury can't run the avatar. The provider rejected this connection. Reconnect it in Avatar settings."
    )
  })
})

it('offers a restart once Mercury is ready', async () => {
  hostProfile({ engine: 'mercury', readiness: { state: 'ready' } })
  await withBanner(async (container) => {
    expect(container.textContent).toContain(
      "Mercury is ready, but the avatar isn't running, so loops and agents are reaching you directly."
    )
    const button = container.querySelector('button')
    expect(button?.textContent).toBe('Restart')
    await act(async () => button?.click())
    expect(mocks.call).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.setEnabled', {
      enabled: true
    })
  })
})

it('does not suggest Claude while the engine is unknown', async () => {
  mocks.call.mockRejectedValue(new Error('unavailable'))
  await withBanner((container) => {
    expect(container.textContent).not.toContain('Claude')
    expect(container.querySelector('button')?.textContent).toBe('Open settings')
  })
})

it('opens the local Avatar settings from an ineligible engine, clearing a previous settings search', () => {
  useAppStore.setState({
    activeView: 'terminal',
    settingsSearchQuery: 'unrelated setting',
    settingsNavigationTarget: {
      pane: 'general',
      repoId: null,
      hostScope: { kind: 'environment', environmentId: 'remote-host' }
    }
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<AvatarDownBanner reason="no-eligible-engine" />))
    const button = container.querySelector('button')
    expect(button?.textContent).toBe('Open settings')
    if (!button) {
      throw new Error('Missing settings recovery button')
    }
    act(() => button.click())

    const state = useAppStore.getState()
    expect(state.activeView).toBe('settings')
    expect(state.settingsNavigationTarget).toEqual({
      pane: 'avatar',
      repoId: null,
      hostScope: { kind: 'local' }
    })
    expect(state.settingsSearchQuery).toBe('')
    expect(state.previousViewBeforeSettings).toBe('terminal')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
