import type { ConnectionState } from '../../../transport/types'
import type { MountAdapter, MountContext } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { hookMount } from '../hook-mount'
import { actionTable } from '../action-table'

const HOST = 'host-1'

/** The protocol gate and capability probe agree on acceptance but not on what a refusal costs. */
export function transportStatusMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'transport.host-status-gates': ({ client }: MountContext) => {
      const useGates = modules.load<typeof import('../../../transport/host-status-gates')>(
        'mobile/src/transport/host-status-gates.ts'
      ).useHostStatusGates
      let connState: ConnectionState = 'connected'
      let gates: ReturnType<typeof useGates> | undefined
      const hook = hookMount(() => {
        gates = useGates({ hostId: HOST, client, connState })
      })
      return {
        action: actionTable('host-status-gates action', {
          mount: hook.mount,
          remount: hook.mount,
          unmount: hook.unmount,
          state: (args) => {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario names one of the connection states the hook switches on.
            connState = String(args.connState ?? 'connected') as ConnectionState
            return hook.update()
          }
        }),
        state: () => ({
          capabilities: gates?.hostCapabilities ?? null,
          floatingWorkspace: gates?.floatingWorkspaceEnabled ?? null,
          appVersion: gates?.desktopAppVersion ?? null,
          verdict: gates?.compatVerdict ?? null,
          pending: gates?.statusPending ?? null
        }),
        dispose: hook.unmount
      }
    },
    'transport.capability-probe': ({ client }: MountContext) => {
      const start = modules.load<typeof import('../../../transport/runtime-capability-probe')>(
        'mobile/src/transport/runtime-capability-probe.ts'
      ).startRuntimeCapabilityProbe
      const published: unknown[] = []
      let stop: (() => void) | null = null
      return {
        action: actionTable('capability-probe action', {
          start: () => {
            stop = start(client, (capabilities) => {
              published.push([...capabilities])
            })
            return
          },
          stop: () => {
            stop?.()
            stop = null
            return
          }
        }),
        state: () => ({ published }),
        dispose: () => stop?.()
      }
    }
  }
}
