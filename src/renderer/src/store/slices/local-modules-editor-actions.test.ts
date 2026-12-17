import { afterEach, expect, it, vi } from 'vitest'
import type { LocalModuleLifecycleRuntime } from '../../../../shared/local-modules/lifecycle'
import { createTestStore } from './store-test-helpers'
import { localModuleLifecycle } from './editor-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

afterEach(() => vi.unstubAllGlobals())

const LIFECYCLE_ID = 'src/renderer/src/store/slices/editor-actions.ts'

function installOwners() {
  const owners = new Map<string, LocalModuleLifecycleRuntime>()
  vi.stubGlobal('__quirkyLocalModules', {
    registerState: (id: string, runtime: LocalModuleLifecycleRuntime) => owners.set(id, runtime)
  })
  return owners
}

it('keeps sidebar action refs stable across swap and rollback and shares one revision counter', async () => {
  const owners = installOwners()
  const store = createTestStore()
  const lifecycle = owners.get(LIFECYCLE_ID)
  if (!lifecycle) {
    throw new Error('Missing installed editor lifecycle')
  }
  store.setState({ activeWorktreeId: 'wt-1' })
  const disposeOverlay = vi.fn()
  const overlay: typeof localModuleLifecycle = {
    ...localModuleLifecycle,
    prepare: (state, own) => {
      const installed = localModuleLifecycle.prepare(state, own)
      own(disposeOverlay)
      return {
        ...installed,
        actions: {
          ...installed.actions,
          showRightSidebarSearch: (owner, lease, payload) =>
            installed.actions.showRightSidebarSearch(owner, lease, {
              query: `overlay:${payload?.query ?? ''}`
            })
        }
      }
    }
  }
  const searchState = () => store.getState().fileSearchStateByWorktree['wt-1']

  const { showRightSidebarSearch, showRightSidebarFiles } = store.getState()
  try {
    showRightSidebarSearch({ query: 'a' })
    const firstRevision = searchState()?.searchRevision ?? 0
    expect(searchState()?.query).toBe('a')

    lifecycle.prepare(overlay).activate()
    expect(store.getState().showRightSidebarSearch).toBe(showRightSidebarSearch)
    showRightSidebarSearch({ query: 'b' })
    expect(searchState()?.query).toBe('overlay:b')
    const overlayRevision = searchState()?.searchRevision ?? 0

    const retired = lifecycle.prepareInstalled().activate()
    showRightSidebarSearch({ query: 'c' })
    expect(searchState()?.query).toBe('c')
    showRightSidebarFiles()
    const clearedRevision = searchState()?.clearDraftRequestId ?? 0

    expect(overlayRevision).toBeGreaterThan(firstRevision)
    expect(searchState()?.searchRevision).toBe(clearedRevision)
    expect(clearedRevision).toBeGreaterThan(overlayRevision)
    expect(store.getState().rightSidebarRouteRequestId).toBe(4)
    await expect(retired.settled).resolves.toEqual([])
    expect(disposeOverlay).toHaveBeenCalledTimes(1)
  } finally {
    await lifecycle.dispose('drain')
  }
})

it('rejects transferred state it cannot interpret', () => {
  expect(() => localModuleLifecycle.decodeState({ value: { revision: 3 } })).toThrow(
    'Incompatible editor action state'
  )
  expect(localModuleLifecycle.decodeState(undefined)).toBeNull()
  expect(localModuleLifecycle.decodeState({ value: null })).toBeNull()
})
