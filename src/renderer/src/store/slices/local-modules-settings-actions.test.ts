import { afterEach, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { LocalModuleLifecycleRuntime } from '../../../../shared/local-modules/lifecycle'
import { createTestStore } from './store-test-helpers'
import { localModuleLifecycle } from './settings-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

afterEach(() => vi.unstubAllGlobals())

function installOwners() {
  const owners = new Map<string, LocalModuleLifecycleRuntime>()
  vi.stubGlobal('__quirkyLocalModules', {
    registerState: (id: string, runtime: LocalModuleLifecycleRuntime) => owners.set(id, runtime)
  })
  return owners
}

it('keeps settings action refs stable across swap and rollback, and settles an in-flight write once', async () => {
  const owners = installOwners()
  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const writes: number[] = []
  vi.stubGlobal('window', {
    api: {
      settings: {
        set: async (updates: Partial<GlobalSettings>) => {
          const size = updates.terminalFontSize ?? 0
          writes.push(size)
          if (writes.length === 1) {
            started.resolve()
            await unblock.promise
          }
          return { terminalFontSize: size }
        }
      }
    }
  })
  const store = createTestStore()
  const lifecycle = owners.get('src/renderer/src/store/slices/settings-actions.ts')
  if (!lifecycle) {
    throw new Error('Missing installed settings lifecycle')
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
          updateSettingsOrThrow: (owner, lease, updates) =>
            installed.actions.updateSettingsOrThrow(owner, lease, {
              ...updates,
              terminalFontSize: (updates.terminalFontSize ?? 0) + 100
            })
        }
      }
    }
  }

  const { updateSettings, updateSettingsOrThrow } = store.getState()
  try {
    const first = updateSettingsOrThrow({ terminalFontSize: 10 })
    await Promise.race([
      started.promise,
      first.then(() => {
        throw new Error('Installed write settled without reaching persistence')
      })
    ])
    lifecycle.prepare(overlay).activate()
    expect(store.getState().updateSettingsOrThrow).toBe(updateSettingsOrThrow)
    const second = updateSettingsOrThrow({ terminalFontSize: 20 })
    const retired = lifecycle.prepareInstalled().activate()
    const third = updateSettings({ terminalFontSize: 30 })

    const turn = Promise.withResolvers<void>()
    setImmediate(turn.resolve)
    await turn.promise
    expect(writes).toEqual([10, 120, 30])
    expect(disposeOverlay).not.toHaveBeenCalled()

    unblock.resolve()
    await Promise.all([first, second, third])
    await expect(retired.settled).resolves.toEqual([])
    expect(disposeOverlay).toHaveBeenCalledTimes(1)
    expect(writes).toEqual([10, 120, 30])
    expect(store.getState().settings?.terminalFontSize).toBe(30)
  } finally {
    unblock.resolve()
    await lifecycle.dispose('drain')
  }
})

it('rejects transferred state it cannot interpret', () => {
  expect(() => localModuleLifecycle.decodeState({ value: { queue: [] } })).toThrow(
    'Incompatible settings action state'
  )
  expect(localModuleLifecycle.decodeState(undefined)).toBeNull()
  expect(localModuleLifecycle.decodeState({ value: null })).toBeNull()
})
