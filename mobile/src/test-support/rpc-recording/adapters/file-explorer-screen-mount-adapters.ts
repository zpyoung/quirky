import { createElement } from 'react'
import { projectMountedScreen, renderedElementProps, screenMount } from '../mounted-screen-tree'
import { mountFixture } from '../recorder-fixture-shape'
import { hostClientContextExposure, loadHostClientContext } from '../host-client-context-exposure'
import type { OperationExposure, operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import type { RpcClientContextValue } from '../../../transport/rpc-client-context-contract'
import { actionTable } from '../action-table'

const HOST = 'host-1'
const WORKTREE = 'wt-files'

/** Exposing the host-client context mounts the real `useHostClient` over a scripted client. */
export const fileExplorerScreenMountExposures: readonly OperationExposure[] = [
  hostClientContextExposure
]

/** The mobile files tab: the directory read, and the capped legacy list it falls back to. */
export function fileExplorerScreenMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'files.explorer-screen': ({ client, effect }) => {
      const Panel = modules.load<typeof import('../../../files/MobileFileExplorerPanel')>(
        'mobile/src/files/MobileFileExplorerPanel.tsx'
      ).MobileFileExplorerPanel
      const hostClientContext = loadHostClientContext(modules)
      const context = mountFixture<RpcClientContextValue>({
        acquire: () => client,
        release: () => {},
        getKnownState: () => 'connected',
        getClientId: () => 'client-1',
        getAllClients: () => [{ hostId: HOST, client }],
        subscribeHostState: () => () => {},
        // A reconnect reaches past the scripted socket, so record it instead.
        forceReconnect: (hostId) => {
          effect('host-client.force-reconnect', { hostId })
          return Promise.resolve()
        }
      })
      const screen = screenMount(
        () =>
          createElement(
            hostClientContext.Provider,
            { value: context },
            createElement(Panel, { hostId: HOST, worktreeId: WORKTREE, name: 'quirky-files' })
          ),
        effect
      )
      return {
        action: actionTable('file explorer action', {
          mount: () => screen.mount(),
          remount: () => screen.mount(),
          unmount: () => screen.unmount(),
          blur: () => {
            return
          }
        }),
        state: () => ({
          ...projectMountedScreen(screen),
          // An inert list never calls `renderItem`; its data is the only record of the rows.
          rows: renderedElementProps(screen.tree(), 'FlatList').flatMap((props) =>
            Array.isArray(props.data)
              ? props.data.map((row: { id?: unknown }) => row?.id)
              : [props.data]
          )
        }),
        dispose: screen.unmount
      }
    }
  }
}
