import { beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { AppState } from '../types'
import { FLOATING_TERMINAL_WORKTREE_ID, getDefaultSettings } from '../../../../shared/constants'
import { createDetectedAgentsSlice } from './detected-agents'

const detectAgents = vi.fn()
const refreshAgents = vi.fn()

globalThis.window = {
  api: {
    preflight: { detectAgents, refreshAgents },
    platform: { get: () => ({ platform: 'darwin' }) }
  } as unknown as Window['api']
} as Window & typeof globalThis

function createTestStore() {
  const store = create<AppState>()(
    (...args) => createDetectedAgentsSlice(...args) as unknown as AppState
  )
  store.setState({
    settings: getDefaultSettings('/tmp'),
    repos: [],
    projects: [],
    worktreesByRepo: {},
    activeRepoId: null,
    activeWorktreeId: null
  })
  return store
}

describe('local detected agent context lifecycle', () => {
  beforeEach(() => {
    detectAgents.mockReset().mockResolvedValue(['claude'])
    refreshAgents.mockReset().mockResolvedValue({
      agents: ['codex'],
      pathSource: 'process_env',
      pathFailureReason: 'none'
    })
  })

  it('deduplicates Floating-first callers without cached or settlement broadcast fanout', async () => {
    let resolveDetection: (agents: string[]) => void = () => {}
    detectAgents.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveDetection = resolve
      })
    )
    const store = createTestStore()
    let broadcasts = 0
    const unsubscribe = store.subscribe(() => {
      broadcasts += 1
    })

    const floating = store.getState().ensureDetectedAgents(FLOATING_TERMINAL_WORKTREE_ID)
    const ordinary = store.getState().ensureDetectedAgents()
    const joinedOrdinary = store.getState().ensureDetectedAgents()

    expect(detectAgents).toHaveBeenCalledTimes(1)
    expect(ordinary).toBe(floating)
    expect(joinedOrdinary).toBe(floating)
    broadcasts = 0
    resolveDetection(['codex'])
    await Promise.all([floating, ordinary, joinedOrdinary])
    expect(broadcasts).toBe(1)

    broadcasts = 0
    await store.getState().ensureDetectedAgents()
    await store.getState().ensureDetectedAgents()
    expect(broadcasts).toBe(0)
    unsubscribe()
  })

  it('does not let an older detect overwrite a successful refresh', async () => {
    let resolveDetection: (agents: string[]) => void = () => {}
    detectAgents.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveDetection = resolve
      })
    )
    const store = createTestStore()

    const detect = store.getState().ensureDetectedAgents()
    await expect(store.getState().refreshDetectedAgents()).resolves.toEqual(['codex'])
    resolveDetection(['claude'])
    await expect(detect).resolves.toEqual(['claude'])

    expect(store.getState().detectedAgentIds).toEqual(['codex'])
    expect(store.getState().localDetectedAgentIdsByContext.host).toEqual(['codex'])
    expect(store.getState().isDetectingAgents).toBe(false)
    expect(store.getState().isDetectingLocalAgentsByContext).toEqual({})
  })

  it('does not let an older failed detect erase a successful refresh', async () => {
    let rejectDetection: (error: Error) => void = () => {}
    detectAgents.mockReturnValueOnce(
      new Promise<string[]>((_resolve, reject) => {
        rejectDetection = reject
      })
    )
    const store = createTestStore()

    const detect = store.getState().ensureDetectedAgents()
    await expect(store.getState().refreshDetectedAgents()).resolves.toEqual(['codex'])
    rejectDetection(new Error('older detect failed'))
    await expect(detect).resolves.toEqual([])

    expect(store.getState().detectedAgentIds).toEqual(['codex'])
    expect(store.getState().localDetectedAgentIdsByContext.host).toEqual(['codex'])
    await expect(store.getState().ensureDetectedAgents()).resolves.toEqual(['codex'])
    expect(detectAgents).toHaveBeenCalledTimes(1)
  })

  it('joins an authoritative refresh instead of starting a later detect', async () => {
    let resolveRefresh: (result: {
      agents: string[]
      pathSource: string
      pathFailureReason: string
    }) => void = () => {}
    refreshAgents.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve
      })
    )
    const store = createTestStore()

    const refresh = store.getState().refreshDetectedAgents()
    const ensure = store.getState().ensureDetectedAgents()
    expect(ensure).toBe(refresh)
    expect(detectAgents).not.toHaveBeenCalled()

    resolveRefresh({
      agents: ['codex'],
      pathSource: 'process_env',
      pathFailureReason: 'none'
    })
    await expect(Promise.all([refresh, ensure])).resolves.toEqual([['codex'], ['codex']])
    expect(store.getState().detectedAgentIds).toEqual(['codex'])
    expect(store.getState().localDetectedAgentIdsByContext.host).toEqual(['codex'])
  })

  it('retries after an authoritative refresh fails without a usable cache', async () => {
    let resolveDetection: (agents: string[]) => void = () => {}
    detectAgents.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveDetection = resolve
      })
    )
    refreshAgents.mockRejectedValueOnce(new Error('transient refresh failure'))
    const store = createTestStore()

    const supersededDetect = store.getState().ensureDetectedAgents(FLOATING_TERMINAL_WORKTREE_ID)
    await expect(
      store.getState().refreshDetectedAgents(FLOATING_TERMINAL_WORKTREE_ID)
    ).resolves.toEqual([])
    resolveDetection(['stale'])
    await expect(supersededDetect).resolves.toEqual(['stale'])

    await expect(
      store.getState().ensureDetectedAgents(FLOATING_TERMINAL_WORKTREE_ID)
    ).resolves.toEqual(['claude'])
    expect(detectAgents).toHaveBeenCalledTimes(2)
    expect(store.getState().localDetectedAgentIdsByContext.host).toEqual(['claude'])
  })
})
