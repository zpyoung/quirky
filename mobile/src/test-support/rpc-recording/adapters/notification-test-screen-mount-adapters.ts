import { createElement } from 'react'
import { performHookAction } from '../hook-mount'
import { projectMountedScreen, renderedElementProps, screenMount } from '../mounted-screen-tree'
import { mountFixture } from '../recorder-fixture-shape'
import { hostClientContextExposure, loadHostClientContext } from '../host-client-context-exposure'
import type { OperationExposure, operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import type { RpcClientContextValue } from '../../../transport/rpc-client-context-contract'
import { actionTable } from '../action-table'

const HOST = 'host-1'

/** Exposing the module-private context mounts the real acquire/release cycle. */
export const notificationTestScreenMountExposures: readonly OperationExposure[] = [
  hostClientContextExposure
]

/** The settings push probe: one `notifications.testPush` per connected desktop. */
export function notificationTestScreenMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'notifications.display-test-screen': ({ client, effect }) => {
      const Probe = modules.load<typeof import('../../../settings/notification-display-test')>(
        'mobile/src/settings/notification-display-test.tsx'
      ).NotificationDisplayTest
      const hostClientContext = loadHostClientContext(modules)
      const context = mountFixture<RpcClientContextValue>({
        acquire: () => client,
        release: () => {},
        closeIfUnused: () => {},
        releaseAndCloseIfUnused: () => {},
        getState: () => 'connected',
        getActivePath: () => 'lan',
        getAllClients: () => [{ hostId: HOST, client }],
        subscribeHostState: () => () => {},
        subscribeAllHosts: () => () => {}
      })
      const screen = screenMount(
        () =>
          createElement(
            hostClientContext.Provider,
            { value: context },
            createElement(Probe, { onTroubleshoot: () => effect('screen.troubleshoot', {}) })
          ),
        effect
      )
      return {
        action: actionTable('notification test action', {
          mount: () => screen.mount(),
          remount: () => screen.mount(),
          unmount: () => screen.unmount(),
          'send-test': () => {
            // An inert Pressable never fires, so call the handler the screen rendered.
            const button = renderedElementProps(screen.tree(), 'Pressable').find(
              (props) => props.accessibilityRole === 'button'
            )
            const press = button?.onPress
            if (typeof press !== 'function') {
              throw new Error('The probe rendered no send button to press')
            }
            return performHookAction(() => press())
          }
        }),
        state: () => projectMountedScreen(screen),
        dispose: screen.unmount
      }
    }
  }
}
