import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../shared/rate-limit-state-factory'
import { buildStoreState } from './ipc-events-agent-status-store-test-fixtures'
import { mountIpcEvents } from './ipc-events-agent-status-window-test-fixtures'

function usage(provider: string, usedPercent: number) {
  return {
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
})

describe('useIpcEvents rate-limit hydration', () => {
  it('does not miss startup usage updates that land between get and subscription', async () => {
    const setRateLimitsFromPush = vi.fn()
    const staleState = createEmptyRateLimitState()
    const freshState = { ...staleState, claude: usage('claude', 12), codex: usage('codex', 24) }
    const state = buildStoreState({ setRateLimitsFromPush })
    let push: ((state: unknown) => void) | undefined

    await mountIpcEvents(
      { getState: () => state },
      {
        rateLimits: {
          get: () => {
            push?.(freshState)
            return Promise.resolve(staleState)
          },
          onUpdate: (listener: (state: unknown) => void) => {
            push = listener
            return () => {}
          }
        }
      }
    )
    await Promise.resolve()

    expect(setRateLimitsFromPush).toHaveBeenLastCalledWith(freshState)
  })
})

describe('useIpcEvents updater integration', () => {
  it('routes updater status events into store state', async () => {
    const setUpdateStatus = vi.fn()
    const removeSshCredentialRequest = vi.fn()
    const state = buildStoreState({ setUpdateStatus, removeSshCredentialRequest })
    let pushStatus: ((status: unknown) => void) | undefined
    let resolveCredential: ((data: { requestId: string }) => void) | undefined

    await mountIpcEvents(
      { getState: () => state },
      {
        updater: {
          onStatus: (listener: typeof pushStatus) => {
            pushStatus = listener
            return () => {}
          }
        },
        ssh: {
          onCredentialResolved: (listener: typeof resolveCredential) => {
            resolveCredential = listener
            return () => {}
          }
        }
      }
    )
    await Promise.resolve()

    expect(setUpdateStatus).toHaveBeenCalledWith({ state: 'idle' })

    const availableStatus = { state: 'available', version: '1.2.3' }
    if (!pushStatus) {
      throw new Error('Expected updater status listener to be registered')
    }
    pushStatus(availableStatus)
    expect(setUpdateStatus).toHaveBeenCalledWith(availableStatus)

    if (!resolveCredential) {
      throw new Error('Expected credential resolved listener to be registered')
    }
    resolveCredential({ requestId: 'req-1' })
    expect(removeSshCredentialRequest).toHaveBeenCalledWith('req-1')
  })

  it('opens Settings from a Settings intent queued before the listener attached', async () => {
    const openSettingsPage = vi.fn()
    let onOpenSettingsRegistered = false
    const state = buildStoreState({ openSettingsPage })

    await mountIpcEvents(
      { getState: () => state },
      {
        ui: {
          onOpenSettings: () => {
            onOpenSettingsRegistered = true
            return () => {}
          },
          // Why: exercise the positive branch — an intent queued before mount is
          // pulled once the renderer's onOpenSettings listener is attached.
          consumePendingOpenSettings: () => Promise.resolve(true)
        }
      }
    )
    // Why: the pending-intent pull is a Promise; flush microtasks before asserting.
    await Promise.resolve()
    await Promise.resolve()

    expect(onOpenSettingsRegistered).toBe(true)
    expect(openSettingsPage).toHaveBeenCalledTimes(1)
  })
})
