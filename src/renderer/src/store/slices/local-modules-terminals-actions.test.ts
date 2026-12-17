import { afterEach, expect, it, vi } from 'vitest'
import type { LocalModuleLifecycleRuntime } from '../../../../shared/local-modules/lifecycle'
import { createTestStore } from './store-test-helpers'
import { localModuleLifecycle } from './terminals-actions'

afterEach(() => vi.unstubAllGlobals())

function installLifecycle() {
  const owners = new Map<string, LocalModuleLifecycleRuntime>()
  vi.stubGlobal('__quirkyLocalModules', {
    registerState: (id: string, runtime: LocalModuleLifecycleRuntime) => owners.set(id, runtime)
  })
  const store = createTestStore()
  const lifecycle = owners.get('src/renderer/src/store/slices/terminals-actions.ts')
  if (!lifecycle) {
    throw new Error('Missing installed terminals lifecycle')
  }
  return { store, lifecycle }
}

function titles(store: ReturnType<typeof createTestStore>) {
  return store.getState().runtimePaneTitlesByTabId['tab-1']?.[1]
}

it('keeps captured action refs across swap and rollback, and settles an in-flight call once', async () => {
  const { store, lifecycle } = installLifecycle()
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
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
          setRuntimePaneTitle: (owner, lease, tabId, paneId, title) => {
            if (title !== 'held') {
              return installed.actions.setRuntimePaneTitle(owner, lease, tabId, paneId, title)
            }
            // the overlay holds this call open so it overlaps later calls
            started.resolve()
            return gate.promise.then(() =>
              installed.actions.setRuntimePaneTitle(owner, lease, tabId, paneId, title)
            )
          }
        }
      }
    }
  }

  const { setRuntimePaneTitle } = store.getState()
  try {
    lifecycle.prepare(overlay).activate()
    expect(store.getState().setRuntimePaneTitle).toBe(setRuntimePaneTitle)
    const held = setRuntimePaneTitle('tab-1', 1, 'held')
    await started.promise
    expect(titles(store)).toBeUndefined()

    const retired = lifecycle.prepareInstalled().activate()
    setRuntimePaneTitle('tab-1', 1, 'later')
    expect(titles(store)).toBe('later')

    const settled = vi.fn()
    void retired.settled.then(settled)
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()

    gate.resolve()
    await held
    await expect(retired.settled).resolves.toEqual([])
    expect(disposeOverlay).toHaveBeenCalledTimes(1)
    // the held call finished last, through the revision that started it
    expect(titles(store)).toBe('held')
    expect(store.getState().setRuntimePaneTitle).toBe(setRuntimePaneTitle)
  } finally {
    gate.resolve()
    await lifecycle.dispose('drain')
  }
})

it('runs the overlay for new calls after activation and installed code after rollback', async () => {
  const { store, lifecycle } = installLifecycle()
  const overlay: typeof localModuleLifecycle = {
    ...localModuleLifecycle,
    prepare: (state, own) => {
      const installed = localModuleLifecycle.prepare(state, own)
      return {
        ...installed,
        actions: {
          ...installed.actions,
          setRuntimePaneTitle: (owner, lease, tabId, paneId, title) =>
            installed.actions.setRuntimePaneTitle(owner, lease, tabId, paneId, `overlay ${title}`)
        }
      }
    }
  }
  const { setRuntimePaneTitle } = store.getState()
  try {
    await lifecycle.prepare(overlay).activate().settled
    setRuntimePaneTitle('tab-1', 1, 'a')
    expect(titles(store)).toBe('overlay a')

    await lifecycle.prepareInstalled().activate().settled
    setRuntimePaneTitle('tab-1', 1, 'b')
    expect(titles(store)).toBe('b')
  } finally {
    await lifecycle.dispose('drain')
  }
})

it('rejects transferred state it cannot interpret', () => {
  expect(() => localModuleLifecycle.decodeState({ value: { queue: [] } })).toThrow(
    'Incompatible terminal action state'
  )
  expect(localModuleLifecycle.decodeState(undefined)).toBeNull()
  expect(localModuleLifecycle.decodeState({ value: null })).toBeNull()
})
