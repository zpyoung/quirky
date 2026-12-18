import { afterEach, expect, it, vi } from 'vitest'
import { clearRuntimeCompatibilityCacheForTests } from '@/runtime/runtime-rpc-client'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host'
import type { LocalModuleLifecycleRuntime } from '../../../../shared/local-modules/lifecycle'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION,
  TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY
} from '../../../../shared/protocol-version'
import type { TerminalQuickCommand } from '../../../../shared/terminal-quick-command-types'
import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '../../../../shared/terminal-quick-commands'
import { stubRuntimeEnvironmentBridge } from '../../runtime/runtime-environment-bridge-fixture'
import { createTestStore } from './store-test-helpers'
import { localModuleLifecycle } from './terminal-quick-command-actions'

const savedCommand: TerminalQuickCommand = {
  id: 'build',
  label: 'Build',
  action: 'terminal-command',
  command: 'pnpm build',
  appendEnter: true,
  scope: { type: 'global' }
}

function success(result: unknown) {
  return { id: 'rpc-1', ok: true, result, _meta: { runtimeId: 'runtime-1' } }
}

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCacheForTests()
})

it('keeps quick command action refs, cached state, and exactly-once queued writes across swap and detach', async () => {
  const owners = new Map<string, LocalModuleLifecycleRuntime>()
  vi.stubGlobal('__quirkyLocalModules', {
    registerState: (id: string, runtime: LocalModuleLifecycleRuntime) => owners.set(id, runtime)
  })
  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const writes: TerminalQuickCommandMutation[] = []
  let saved: TerminalQuickCommand[] = [savedCommand]
  stubRuntimeEnvironmentBridge({
    call: async ({
      method,
      params
    }: {
      method: string
      params?: { mutation: TerminalQuickCommandMutation }
    }) => {
      if (method === 'status.get') {
        return success({
          runtimeId: 'runtime-1',
          graphStatus: 'ready',
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
          capabilities: [TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY]
        })
      }
      if (method === 'settings.getTerminalQuickCommands') {
        return success({ terminalQuickCommands: saved })
      }
      if (method === 'settings.updateTerminalQuickCommands' && params) {
        writes.push(params.mutation)
        if (writes.length === 1) {
          started.resolve()
          await unblock.promise
        }
        saved = applyTerminalQuickCommandMutation(saved, params.mutation)
        return success({ terminalQuickCommands: saved })
      }
      throw new Error(`Unexpected method: ${method}`)
    }
  })
  const store = createTestStore()
  const lifecycle = owners.get('src/renderer/src/store/slices/terminal-quick-command-actions.ts')
  if (!lifecycle) {
    throw new Error('Missing installed quick command lifecycle')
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
          upsert: (persist, lease, hostId, command) =>
            installed.actions.upsert(persist, lease, hostId, {
              ...command,
              label: `Preview: ${command.label}`
            })
        }
      }
    }
  }

  const environmentId = 'env-local-modules-commands'
  const host = toRuntimeExecutionHostId(environmentId)
  const { upsertTerminalQuickCommand: upsert, deleteTerminalQuickCommand: remove } =
    store.getState()
  const installedEdit = { ...savedCommand, label: 'Release build' }
  const overlayEdit = { ...savedCommand, label: 'Debug build' }
  const patchedEdit = { ...overlayEdit, label: 'Preview: Debug build' }
  const afterDetach = { ...savedCommand, id: 'format', label: 'Format', command: 'pnpm format' }
  try {
    await store.getState().loadRuntimeTerminalQuickCommands(environmentId)
    const cache = store.getState().runtimeTerminalQuickCommands
    expect(cache.get(environmentId)?.commands).toEqual([savedCommand])

    const first = upsert(host, installedEdit)
    await Promise.race([
      started.promise,
      first.then(() => {
        throw new Error('Installed write settled without reaching the runtime')
      })
    ])
    lifecycle.prepare(overlay).activate()
    expect(store.getState().upsertTerminalQuickCommand).toBe(upsert)
    const second = upsert(host, overlayEdit)
    const retired = lifecycle.prepareInstalled().activate()
    expect(store.getState().upsertTerminalQuickCommand).toBe(upsert)
    expect(store.getState().deleteTerminalQuickCommand).toBe(remove)
    const third = upsert(host, afterDetach)

    const turn = Promise.withResolvers<void>()
    setImmediate(turn.resolve)
    await turn.promise
    expect(writes).toEqual([{ type: 'upsert', command: installedEdit }])
    expect(store.getState().runtimeTerminalQuickCommands).toBe(cache)
    expect(disposeOverlay).not.toHaveBeenCalled()

    unblock.resolve()
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true])
    await expect(retired.settled).resolves.toEqual([])
    expect(disposeOverlay).toHaveBeenCalledTimes(1)
    expect(writes).toEqual([
      { type: 'upsert', command: installedEdit },
      { type: 'upsert', command: patchedEdit },
      { type: 'upsert', command: afterDetach }
    ])
    expect(store.getState().runtimeTerminalQuickCommands.get(environmentId)?.commands).toEqual([
      patchedEdit,
      afterDetach
    ])
  } finally {
    unblock.resolve()
    await lifecycle.dispose('drain')
  }
})
