import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { startTerminalSessionNameSync } from './terminal-session-name-sync'
import {
  readTerminalSessionName,
  resetTerminalSessionNamesForTest,
  terminalSessionNameKey
} from './terminal-session-names'

const memory = new Map<string, string>()

function state(customTitle: string | undefined, withAgent = true): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync reads only the fields below.
  return {
    tabsByWorktree: { wt: [{ id: 'tab-1', worktreeId: 'wt', customTitle }] },
    terminalLayoutsByTabId: {},
    retainedAgentsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    agentStatusByPaneKey: withAgent
      ? {
          'tab-1:leaf-1': {
            paneKey: 'tab-1:leaf-1',
            tabId: 'tab-1',
            worktreeId: 'wt',
            agentType: 'claude',
            state: 'working',
            providerSession: { id: 'session-1' }
          }
        }
      : {}
  } as unknown as AppState
}

describe('terminal session name sync', () => {
  beforeEach(() => {
    memory.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value)
    })
    resetTerminalSessionNamesForTest()
  })

  it('keeps a renamed tab name after its agent is gone, and forgets it when the name is cleared', () => {
    let current = state(undefined)
    let listener: (next: AppState, previous: AppState) => void = () => {}
    const stop = startTerminalSessionNameSync({
      getState: () => current,
      subscribe: (callback) => {
        listener = callback
        return () => {}
      }
    })
    const key = terminalSessionNameKey('local', 'claude', 'session-1')

    const named = state('  Fix login  ')
    listener(named, current)
    current = named
    expect(readTerminalSessionName(key)).toBe('Fix login')

    const closed = state(undefined, false)
    listener(closed, current)
    current = closed
    expect(readTerminalSessionName(key)).toBe('Fix login')

    const cleared = state(undefined)
    listener(cleared, current)
    expect(readTerminalSessionName(key)).toBeUndefined()
    stop()
  })
})
