import { afterEach, expect, it, vi } from 'vitest'
import type { LocalModuleLifecycleRuntime } from '../../../../shared/local-modules/lifecycle'
import { createTestStore } from './store-test-helpers'
import { localModuleLifecycle } from './worktrees-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

afterEach(() => vi.unstubAllGlobals())

function installOwners() {
  const owners = new Map<string, LocalModuleLifecycleRuntime>()
  vi.stubGlobal('__quirkyLocalModules', {
    registerState: (id: string, runtime: LocalModuleLifecycleRuntime) => owners.set(id, runtime)
  })
  return owners
}

it('keeps worktree action refs stable across swap and rollback, in call order', async () => {
  const owners = installOwners()
  const store = createTestStore()
  const lifecycle = owners.get('src/renderer/src/store/slices/worktrees-actions.ts')
  if (!lifecycle) {
    throw new Error('Missing installed worktrees lifecycle')
  }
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
          setRenamingWorktreeId: (owner, lease, request) =>
            installed.actions.setRenamingWorktreeId(owner, lease, `overlay:${String(request)}`)
        }
      }
    }
  }

  const { setRenamingWorktreeId } = store.getState()
  const seen: unknown[] = []
  const unsubscribe = store.subscribe((state) => seen.push(state.renamingWorktreeId))
  try {
    setRenamingWorktreeId('a')
    lifecycle.prepare(overlay).activate()
    expect(store.getState().setRenamingWorktreeId).toBe(setRenamingWorktreeId)
    setRenamingWorktreeId('b')
    setRenamingWorktreeId('c')
    const retired = lifecycle.prepareInstalled().activate()
    setRenamingWorktreeId('d')

    await expect(retired.settled).resolves.toEqual([])
    expect(disposeOverlay).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([
      { worktreeId: 'a' },
      { worktreeId: 'overlay:b' },
      { worktreeId: 'overlay:c' },
      { worktreeId: 'd' }
    ])
  } finally {
    unsubscribe()
    await lifecycle.dispose('drain')
  }
})

it('rejects transferred state it cannot interpret', () => {
  expect(() => localModuleLifecycle.decodeState({ value: { queue: [] } })).toThrow(
    'Incompatible worktree action state'
  )
  expect(localModuleLifecycle.decodeState(undefined)).toBeNull()
  expect(localModuleLifecycle.decodeState({ value: null })).toBeNull()
})
