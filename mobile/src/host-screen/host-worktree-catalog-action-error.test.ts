import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../cache/worktree-cache', () => ({ setCachedWorktrees: () => {} }))
vi.mock('../storage/preferences', () => ({ savePinnedIds: async () => {} }))
vi.mock('../worktree/host-worktree-refresh', () => ({ startHostWorktreeRefresh: () => () => {} }))
vi.mock('../transport/use-worktree-resync', () => ({
  useWorktreeResync: () => ({ refreshing: false, onRefresh: async () => {} })
}))

import { mountHookAsync } from '../test-support/mounted-react'
import { useHostWorktreeCatalog } from './use-host-worktree-catalog'

type Worktree = { worktreeId: string; repo: string; isPinned: boolean }

const CONFIRMED: Worktree[] = [{ worktreeId: 'wt-1', repo: 'quirky', isPinned: false }]

// A confirmed catalog disproves a transient action failure; only the user's dismiss also clears it.
function catalogHook(fetched: unknown, actionErrors: string[], catalogErrors: (string | null)[]) {
  const state = {
    clientRef: { current: {} },
    fetchWorktreesInFlightRef: { current: false },
    newWorktreeModalVisibleRef: { current: false },
    setActionError: (value: string) => actionErrors.push(value),
    setCatalogError: (value: string | null) => catalogErrors.push(value),
    setLastKnownWorktrees: () => {},
    setOptimisticActiveWorktreeIdentity: () => {},
    setPinnedIds: (apply: (previous: Set<string>) => Set<string>) => apply(new Set()),
    setServerWorkspaces: () => {},
    setSleptIds: (apply: (previous: Set<string>) => Set<string>) => apply(new Set()),
    setWorktrees: () => {},
    setWorktreesLoaded: () => {},
    worktreeCatalogRef: {
      current: { fetch: async () => fetched, admit: () => (fetched === null ? null : CONFIRMED) }
    }
  }
  return {
    client: state.clientRef.current,
    connState: 'connected',
    embedded: true,
    fetchRepoMetadata: async () => {},
    hostCapabilities: [],
    hostId: 'host-1',
    state,
    syncViewSettingsFromDesktop: async () => {}
  }
}

async function fetchWith(fetched: unknown): Promise<{
  actionErrors: string[]
  catalogErrors: (string | null)[]
}> {
  const actionErrors: string[] = []
  const catalogErrors: (string | null)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads the members named above off `state` and the rest of its arguments only to decide whether to fetch; every module that would reach further is mocked in this file.
  const args = catalogHook(fetched, actionErrors, catalogErrors) as unknown as Parameters<
    typeof useHostWorktreeCatalog
  >[0]
  const catalog = await mountHookAsync(() => useHostWorktreeCatalog(args), undefined)
  await act(async () => {
    await catalog.current.fetchWorktrees()
  })
  return { actionErrors, catalogErrors }
}

describe('a catalog the host confirmed', () => {
  it('clears the action failure the list is still showing', async () => {
    const { actionErrors, catalogErrors } = await fetchWith({
      kind: 'response',
      pending: { admission: { kind: 'valid' } }
    })
    expect(actionErrors).toEqual([''])
    expect(catalogErrors).toEqual([null])
  })

  it('leaves it standing when the request itself failed, which proves nothing', async () => {
    const { actionErrors, catalogErrors } = await fetchWith({
      kind: 'request_failed',
      code: 'network_error'
    })
    expect(actionErrors).toEqual([])
    expect(catalogErrors).toEqual(['network_error'])
  })
})
