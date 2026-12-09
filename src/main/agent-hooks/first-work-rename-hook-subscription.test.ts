import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EnrichedAgentHookEventPayload } from './server'

const hooks = vi.hoisted(() => {
  const listeners: ((event: EnrichedAgentHookEventPayload) => void)[] = []
  return { listeners, rename: vi.fn(() => Promise.resolve()) }
})

vi.mock('./server', () => ({
  agentHookServer: {
    subscribeEnrichedStatus: (listener: (event: EnrichedAgentHookEventPayload) => void) => {
      hooks.listeners.push(listener)
      return () => {}
    }
  }
}))
vi.mock('./first-work-branch-rename', () => ({
  maybeAutoRenameBranchOnFirstWork: hooks.rename
}))

import { installFirstWorkRenameHookSubscription } from './first-work-rename-hook-subscription'

function working(over: Partial<EnrichedAgentHookEventPayload> = {}): EnrichedAgentHookEventPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the subscription reads only the routing, payload and gate fields set here.
  return {
    paneKey: 'pane-1',
    tabId: 'tab-1',
    worktreeId: 'repo::/wt',
    connectionId: null,
    receivedAt: 1,
    stateStartedAt: 1,
    payload: { state: 'working', prompt: 'Fix the auth bug', agentType: 'claude' },
    ...over
  } as EnrichedAgentHookEventPayload
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the subscription only forwards the deps to the mocked rename entry.
const deps = {} as Parameters<typeof installFirstWorkRenameHookSubscription>[0]

beforeEach(() => {
  hooks.listeners.length = 0
  hooks.rename.mockClear()
})

// Why: the rename used to hang off the window's hook listener, which headless serve never installs.
describe('first-work rename hook subscription', () => {
  it('arms rename from the hook store with no window', () => {
    installFirstWorkRenameHookSubscription(deps)
    hooks.listeners[0](working())

    expect(hooks.rename).toHaveBeenCalledTimes(1)
    expect(hooks.rename.mock.calls[0]).toEqual([
      expect.objectContaining({ paneKey: 'pane-1', state: 'working', prompt: 'Fix the auth bug' }),
      deps
    ])
  })

  it('keeps the window path gates: identity refreshes, restored rows and structured rows', () => {
    installFirstWorkRenameHookSubscription(deps)
    hooks.listeners[0](working({ providerSessionOnly: true }))
    hooks.listeners[0](working({ restoredUnconfirmed: true }))
    hooks.listeners[0](working({ structuredHost: 'owned' }))

    expect(hooks.rename).not.toHaveBeenCalled()
  })
})
