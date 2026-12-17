import { afterEach, expect, it, vi } from 'vitest'
import type { LocalModuleLifecycleRuntime } from '../../../../shared/local-modules/lifecycle'
import { createTabsSliceMockApi } from './tabs-slice-test-harness'
import { createTestStore } from './store-test-helpers'
import { localModuleLifecycle } from './tabs-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

const WT = 'repo1::/tmp/feature'

afterEach(() => vi.unstubAllGlobals())

function installOwners() {
  const owners = new Map<string, LocalModuleLifecycleRuntime>()
  vi.stubGlobal('__quirkyLocalModules', {
    registerState: (id: string, runtime: LocalModuleLifecycleRuntime) => owners.set(id, runtime)
  })
  return owners
}

it('keeps tab action refs stable across swap and rollback, and settles an in-flight call once', async () => {
  const owners = installOwners()
  createTabsSliceMockApi()
  const store = createTestStore()
  const lifecycle = owners.get('src/renderer/src/store/slices/tabs-actions.ts')
  if (!lifecycle) {
    throw new Error('Missing installed tabs lifecycle')
  }
  const tab = store.getState().createUnifiedTab(WT, 'terminal')
  const gate = Promise.withResolvers<void>()
  const disposeSlow = vi.fn()
  const disposePrefixed = vi.fn()
  const slow: typeof localModuleLifecycle = {
    ...localModuleLifecycle,
    prepare: (state, own) => {
      const installed = localModuleLifecycle.prepare(state, own)
      own(disposeSlow)
      return {
        ...installed,
        actions: {
          ...installed.actions,
          // returning the promise keeps this generation leased until the gate opens
          setUnifiedTabColor: (owner, lease, tabId, color, opts) =>
            gate.promise.then(() =>
              installed.actions.setUnifiedTabColor(owner, lease, tabId, color, opts)
            )
        }
      }
    }
  }
  const prefixed: typeof localModuleLifecycle = {
    ...localModuleLifecycle,
    prepare: (state, own) => {
      const installed = localModuleLifecycle.prepare(state, own)
      own(disposePrefixed)
      return {
        ...installed,
        actions: {
          ...installed.actions,
          setTabLabel: (owner, lease, tabId, label) =>
            installed.actions.setTabLabel(owner, lease, tabId, `overlay:${label}`)
        }
      }
    }
  }
  const labelOf = (): string | undefined => store.getState().unifiedTabsByWorktree[WT][0].label

  const { setTabLabel, setUnifiedTabColor } = store.getState()
  try {
    lifecycle.prepare(slow).activate()
    expect(store.getState().setTabLabel).toBe(setTabLabel)
    setUnifiedTabColor(tab.id, 'red')
    expect(store.getState().unifiedTabsByWorktree[WT][0].color).not.toBe('red')

    const slowRetirement = lifecycle.prepare(prefixed).activate()
    setTabLabel(tab.id, 'one')
    expect(labelOf()).toBe('overlay:one')
    const rollback = lifecycle.prepareInstalled().activate()
    setTabLabel(tab.id, 'two')
    expect(labelOf()).toBe('two')
    await rollback.settled
    expect(disposePrefixed).toHaveBeenCalledTimes(1)
    expect(disposeSlow).not.toHaveBeenCalled()

    gate.resolve()
    await expect(slowRetirement.settled).resolves.toEqual([])
    expect(store.getState().unifiedTabsByWorktree[WT][0].color).toBe('red')
    expect(disposeSlow).toHaveBeenCalledTimes(1)
  } finally {
    gate.resolve()
    await lifecycle.dispose('drain')
  }
})

it('pins and unpins through the installed owner', () => {
  installOwners()
  createTabsSliceMockApi()
  const store = createTestStore()
  const tab = store.getState().createUnifiedTab(WT, 'terminal')
  store.getState().pinTab(tab.id)
  expect(store.getState().unifiedTabsByWorktree[WT][0].isPinned).toBe(true)
  store.getState().unpinTab(tab.id)
  expect(store.getState().unifiedTabsByWorktree[WT][0].isPinned).toBe(false)
})

it('rejects transferred state it cannot interpret', () => {
  expect(() => localModuleLifecycle.decodeState({ value: { queue: [] } })).toThrow(
    'Incompatible tabs action state'
  )
  expect(localModuleLifecycle.decodeState(undefined)).toBeNull()
  expect(localModuleLifecycle.decodeState({ value: null })).toBeNull()
})
